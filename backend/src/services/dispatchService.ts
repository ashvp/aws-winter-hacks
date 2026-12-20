import type { DispatchPlanResponse, DispatchRecommendation, Urgency } from '@blanket-run/shared';
import { etaMinutes, totalItems } from '@blanket-run/shared';
import { listBundles } from './inventoryService.js';
import { buildRoutingNetwork } from './routingService.js';
import { listSheltersAndRequests } from './shelterService.js';
import { enrichSheltersWithWeather } from './weatherService.js';

const URGENCY_SCORE: Record<Urgency, number> = {
  CRITICAL: 30,
  HIGH: 18,
  NORMAL: 8,
};

export async function computeDispatchPlan(): Promise<DispatchPlanResponse> {
  const [bundles, rawShelters, network] = await Promise.all([
    listBundles(),
    listSheltersAndRequests(),
    buildRoutingNetwork(),
  ]);
  const shelters = await enrichSheltersWithWeather(rawShelters);

  const available = bundles.filter((b) => b.status === 'AVAILABLE');
  const openReqs = shelters.flatMap((s) =>
    s.requests
      .filter((r) => r.status === 'OPEN' || r.status === 'PARTIAL')
      .map((r) => ({ req: r, shelter: s }))
  );

  // Track virtual remaining demand as we greedily pair bundles to best-scoring shelters
  const remainingByReq = new Map(
    openReqs.map(({ req }) => [req.id, { ...req.remaining }])
  );
  const usedBundles = new Set<string>();
  const recommendations: DispatchRecommendation[] = [];

  for (let round = 0; round < available.length; round++) {
    let best: DispatchRecommendation | null = null;

    for (const bundle of available) {
      if (usedBundles.has(bundle.id)) continue;

      for (const { req, shelter } of openReqs) {
        const rem = remainingByReq.get(req.id);
        if (!rem) continue;

        const matchedItems = {
          blankets: Math.min(bundle.items.blankets, rem.blankets),
          adultJackets: Math.min(bundle.items.adultJackets, rem.adultJackets),
          kidsJackets: Math.min(bundle.items.kidsJackets, rem.kidsJackets),
        };
        const matchTotal = totalItems(matchedItems);
        if (matchTotal <= 0) continue;

        const neededTotal = Math.max(1, totalItems(req.needed));
        const deliveredTotal = totalItems(req.delivered);
        const fulfillmentRatio = Math.min(1, deliveredTotal / neededTotal);
        const fairSharePct = Math.round(fulfillmentRatio * 100);
        const coldBoost = Boolean(shelter.weather?.coldBoost);

        const shortest = network.shortestPath(bundle.collectionPointId, shelter.id);
        const distanceKm = shortest.distanceKm;

        const priorityScore = Math.round(
          URGENCY_SCORE[req.urgency] +
            (coldBoost ? 14 : 0) +
            (1 - fulfillmentRatio) * 24 +
            matchTotal * 1.5 -
            distanceKm * 1.4
        );

        const reasonParts: string[] = [];
        if (shelter.weather?.summary) reasonParts.push(shelter.weather.summary);
        reasonParts.push(`${fairSharePct}% covered`);
        reasonParts.push(`${distanceKm.toFixed(1)} km`);

        if (!best || priorityScore > best.priorityScore) {
          best = {
            bundleId: bundle.id,
            bundleShortCode: bundle.shortCode,
            collectionPointName: bundle.collectionPointName || 'Hub',
            requestId: req.id,
            shelterId: shelter.id,
            shelterName: shelter.name,
            urgency: req.urgency,
            distanceKm: Math.round(distanceKm * 10) / 10,
            etaMinutes: etaMinutes(distanceKm),
            matchedItems,
            fairSharePct,
            coldBoost,
            priorityScore,
            reason: reasonParts.join(' · '),
          };
        }
      }
    }

    if (!best) break;
    usedBundles.add(best.bundleId);
    const rem = remainingByReq.get(best.requestId);
    if (rem) {
      rem.blankets = Math.max(0, rem.blankets - best.matchedItems.blankets);
      rem.adultJackets = Math.max(0, rem.adultJackets - best.matchedItems.adultJackets);
      rem.kidsJackets = Math.max(0, rem.kidsJackets - best.matchedItems.kidsJackets);
    }
    recommendations.push(best);
  }

  return {
    algorithm: 'FAIRSHARE_FLOYD_WARSHALL',
    generatedAt: new Date().toISOString(),
    recommendations,
  };
}
