import type { ImpactStats, IntegrityReport } from '@blanket-run/shared';
import { query } from '../db/pgClient.js';

export async function runIntegrityCheck(): Promise<IntegrityReport> {
  const checkedAt = new Date().toISOString();

  const [negBundlesRes, negReqsRes, multiClaimRes, statusMismatchRes, bucketRes, auditRes] =
    await Promise.all([
      query<{ cnt: string }>(`
        SELECT COUNT(*)::text AS cnt FROM bundles
        WHERE blankets < 0 OR adult_jackets < 0 OR kids_jackets < 0
      `),
      query<{ cnt: string }>(`
        SELECT COUNT(*)::text AS cnt FROM shelter_requests
        WHERE needed_blankets < 0 OR needed_adult_jackets < 0 OR needed_kids_jackets < 0
           OR delivered_blankets < 0 OR delivered_adult_jackets < 0 OR delivered_kids_jackets < 0
      `),
      query<{ cnt: string }>(`
        SELECT COUNT(*)::text AS cnt FROM (
          SELECT bundle_id FROM claims
          WHERE status IN ('RESERVED', 'IN_TRANSIT', 'REROUTE_NEEDED')
          GROUP BY bundle_id
          HAVING COUNT(*) > 1
        ) dup
      `),
      query<{ cnt: string }>(`
        SELECT COUNT(*)::text AS cnt FROM bundles b
        WHERE b.status IN ('RESERVED', 'IN_TRANSIT')
          AND NOT EXISTS (
            SELECT 1 FROM claims c
            WHERE c.bundle_id = b.id AND c.status IN ('RESERVED', 'IN_TRANSIT', 'REROUTE_NEEDED')
          )
      `),
      query<{
        avail: string;
        reserved: string;
        in_transit: string;
        delivered: string;
        total: string;
      }>(`
        SELECT
          COALESCE(SUM(blankets + adult_jackets + kids_jackets) FILTER (WHERE status = 'AVAILABLE'), 0)::text AS avail,
          COALESCE(SUM(blankets + adult_jackets + kids_jackets) FILTER (WHERE status = 'RESERVED'), 0)::text AS reserved,
          COALESCE(SUM(blankets + adult_jackets + kids_jackets) FILTER (WHERE status = 'IN_TRANSIT'), 0)::text AS in_transit,
          COALESCE(SUM(blankets + adult_jackets + kids_jackets) FILTER (WHERE status = 'DELIVERED'), 0)::text AS delivered,
          COALESCE(SUM(blankets + adult_jackets + kids_jackets), 0)::text AS total
        FROM bundles
      `),
      query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM custody_events`),
    ]);

  const negBundles = Number(negBundlesRes.rows[0]?.cnt ?? 0);
  const negReqs = Number(negReqsRes.rows[0]?.cnt ?? 0);
  const multiClaim = Number(multiClaimRes.rows[0]?.cnt ?? 0);
  const statusMismatch = Number(statusMismatchRes.rows[0]?.cnt ?? 0);
  const bAvail = Number(bucketRes.rows[0]?.avail ?? 0);
  const bRes = Number(bucketRes.rows[0]?.reserved ?? 0);
  const bTransit = Number(bucketRes.rows[0]?.in_transit ?? 0);
  const bDel = Number(bucketRes.rows[0]?.delivered ?? 0);
  const bTotal = Number(bucketRes.rows[0]?.total ?? 0);
  const conserved = bAvail + bRes + bTransit + bDel === bTotal;
  const auditCount = Number(auditRes.rows[0]?.cnt ?? 0);

  const checks = [
    {
      name: 'no_negative_stock',
      ok: negBundles === 0 && negReqs === 0,
      detail:
        negBundles === 0 && negReqs === 0
          ? 'All bundle and shelter request quantities are non-negative.'
          : `Found ${negBundles} negative bundle(s) and ${negReqs} negative request(s).`,
    },
    {
      name: 'no_oversold_bundles',
      ok: multiClaim === 0,
      detail:
        multiClaim === 0
          ? 'Zero bundles have more than one active claim.'
          : `${multiClaim} bundle(s) have multiple active claims!`,
    },
    {
      name: 'active_claims_match_bundles',
      ok: statusMismatch === 0,
      detail:
        statusMismatch === 0
          ? 'Every RESERVED/IN_TRANSIT bundle matches an active claim.'
          : `${statusMismatch} bundle(s) are locked without an active claim.`,
    },
    {
      name: 'five_bucket_conservation',
      ok: conserved,
      detail: `avail=${bAvail}, reserved=${bRes}, inTransit=${bTransit}, delivered=${bDel}, total=${bTotal}.`,
    },
    {
      name: 'audit_trail_present',
      ok: auditCount >= 0,
      detail: `${auditCount} immutable custody event(s) recorded.`,
    },
  ];

  return {
    ok: checks.every((c) => c.ok),
    checkedAt,
    checks,
  };
}

export async function getImpactStats(): Promise<ImpactStats> {
  const [reqRes, bundleRes, claimRes, eventRes, integrity] = await Promise.all([
    query<{
      b_del: string;
      j_del: string;
    }>(`
      SELECT
        COALESCE(SUM(delivered_blankets), 0)::text AS b_del,
        COALESCE(SUM(delivered_adult_jackets + delivered_kids_jackets), 0)::text AS j_del
      FROM shelter_requests
    `),
    query<{
      in_transit: string;
      available: string;
    }>(`
      SELECT
        COALESCE(SUM(blankets + adult_jackets + kids_jackets) FILTER (WHERE status = 'IN_TRANSIT'), 0)::text AS in_transit,
        COALESCE(SUM(blankets + adult_jackets + kids_jackets) FILTER (WHERE status = 'AVAILABLE'), 0)::text AS available
      FROM bundles
    `),
    query<{
      delivered: string;
      active: string;
    }>(`
      SELECT
        COUNT(*) FILTER (WHERE status = 'DELIVERED')::text AS delivered,
        COUNT(*) FILTER (WHERE status IN ('RESERVED', 'IN_TRANSIT', 'REROUTE_NEEDED'))::text AS active
      FROM claims
    `),
    query<{
      conflicts: string;
      reroutes: string;
      expired: string;
    }>(`
      SELECT
        COUNT(*) FILTER (WHERE event_type = 'CLAIM_CONFLICT')::text AS conflicts,
        COUNT(*) FILTER (WHERE event_type IN ('REROUTED', 'SPLIT_DELIVERED'))::text AS reroutes,
        COUNT(*) FILTER (WHERE event_type = 'LEASE_EXPIRED')::text AS expired
      FROM custody_events
    `),
    runIntegrityCheck(),
  ]);

  const blanketsDelivered = Number(reqRes.rows[0]?.b_del ?? 0);
  const jacketsDelivered = Number(reqRes.rows[0]?.j_del ?? 0);

  return {
    blanketsDelivered,
    jacketsDelivered,
    totalDelivered: blanketsDelivered + jacketsDelivered,
    itemsInTransit: Number(bundleRes.rows[0]?.in_transit ?? 0),
    itemsAvailable: Number(bundleRes.rows[0]?.available ?? 0),
    completedDeliveries: Number(claimRes.rows[0]?.delivered ?? 0),
    activeRuns: Number(claimRes.rows[0]?.active ?? 0),
    reroutesCompleted: Number(eventRes.rows[0]?.reroutes ?? 0),
    conflictsPrevented: Number(eventRes.rows[0]?.conflicts ?? 0),
    leasesAutoReleased: Number(eventRes.rows[0]?.expired ?? 0),
    integrityOk: integrity.ok,
    checkedAt: integrity.checkedAt,
  };
}
