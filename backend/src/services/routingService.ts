import type { RoutingGraphInfo } from '@blanket-run/shared';
import { etaMinutes, haversineKm } from '@blanket-run/shared';
import { query } from '../db/pgClient.js';

export interface RoadNode {
  id: string;
  name: string;
  kind: 'HUB' | 'SHELTER' | 'JUNCTION';
  lat: number;
  lng: number;
}

export interface OptimizedLeg {
  toStopId: string;
  distanceKm: number;
  etaMinutes: number;
  corridorHops: string[];
  pathCoords: [number, number][];
}

export interface OptimizedRouteResult {
  orderedStopIds: string[];
  totalDistanceKm: number;
  totalEtaMinutes: number;
  legs: OptimizedLeg[];
  routePolyline: [number, number][];
}

export interface DetourAnalysis {
  detourKm: number;
  alreadyOnRoute: boolean;
  roadDistanceKm: number;
  corridorHops: string[];
}

export interface RoutingNetwork {
  nodes: RoadNode[];
  dist: number[][];
  next: (number | null)[][];
  info: RoutingGraphInfo;
  shortestDistanceKm(fromId: string, toId: string): number;
  shortestPath(fromId: string, toId: string): {
    distanceKm: number;
    nodeIds: string[];
    hops: string[];
    coords: [number, number][];
  };
  nearestNodeId(lat: number, lng: number): string;
  distanceFromCoordsToNode(lat: number, lng: number, targetId: string): {
    distanceKm: number;
    hops: string[];
    coords: [number, number][];
  };
  optimizeStops(startLat: number, startLng: number, stopIds: string[]): OptimizedRouteResult;
  computeDetourKm(
    startLat: number,
    startLng: number,
    currentStopIds: string[],
    replacedStopId: string,
    candidateStopId: string
  ): DetourAnalysis;
}

const ROAD_FACTOR = 1.22;

const BASE_JUNCTIONS: RoadNode[] = [
  { id: 'jnc-ito', name: 'ITO Bridge Junction', kind: 'JUNCTION', lat: 28.6289, lng: 77.241 },
  { id: 'jnc-india-gate', name: 'India Gate Circle', kind: 'JUNCTION', lat: 28.6129, lng: 77.2295 },
  { id: 'jnc-moolchand', name: 'Moolchand Ring Road', kind: 'JUNCTION', lat: 28.5644, lng: 77.2342 },
  { id: 'jnc-isbt-ring', name: 'ISBT Ring Road', kind: 'JUNCTION', lat: 28.6725, lng: 77.2135 },
  { id: 'jnc-dhaulakuan', name: 'Dhaula Kuan Interchange', kind: 'JUNCTION', lat: 28.5921, lng: 77.1615 },
];

// Core Delhi NCR road corridors (undirected). Road weight = haversineKm * ROAD_FACTOR.
const BASE_EDGES: Array<[string, string]> = [
  // Central Connaught Place outward
  ['cp-cp', 'jnc-ito'],
  ['cp-cp', 'jnc-india-gate'],
  ['cp-cp', 'jnc-isbt-ring'],
  ['cp-cp', 'jnc-dhaulakuan'],
  ['cp-cp', 'shl-kgate'],
  // East & North-East Ring Road corridors
  ['jnc-ito', 'shl-yamuna'],
  ['jnc-ito', 'shl-skk'],
  ['jnc-ito', 'jnc-india-gate'],
  ['jnc-isbt-ring', 'shl-kgate'],
  ['shl-kgate', 'shl-yamuna'],
  // South & South-East Ring Road corridors
  ['jnc-india-gate', 'shl-skk'],
  ['jnc-india-gate', 'jnc-moolchand'],
  ['shl-skk', 'jnc-moolchand'],
  ['jnc-moolchand', 'shl-aiims'],
  ['jnc-moolchand', 'cp-hk'],
  ['shl-aiims', 'cp-hk'],
  ['shl-aiims', 'jnc-dhaulakuan'],
  ['cp-hk', 'jnc-dhaulakuan'],
  // North-West corridor
  ['cp-roh', 'jnc-isbt-ring'],
  ['cp-roh', 'jnc-dhaulakuan'],
];

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export async function buildRoutingNetwork(): Promise<RoutingNetwork> {
  const startMs = Date.now();

  const [cpRes, shlRes] = await Promise.all([
    query('SELECT id, name, lat, lng FROM collection_points'),
    query('SELECT id, name, lat, lng FROM shelters'),
  ]);

  const nodes: RoadNode[] = [
    ...cpRes.rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      kind: 'HUB' as const,
      lat: Number(r.lat),
      lng: Number(r.lng),
    })),
    ...shlRes.rows.map((r) => ({
      id: String(r.id),
      name: String(r.name),
      kind: 'SHELTER' as const,
      lat: Number(r.lat),
      lng: Number(r.lng),
    })),
    ...BASE_JUNCTIONS,
  ];

  const indexById = new Map<string, number>();
  nodes.forEach((n, idx) => indexById.set(n.id, idx));

  const V = nodes.length;
  const dist: number[][] = Array.from({ length: V }, (_, i) =>
    Array.from({ length: V }, (_, j) => (i === j ? 0 : Infinity))
  );
  const next: (number | null)[][] = Array.from({ length: V }, (_, i) =>
    Array.from({ length: V }, (_, j) => (i === j ? i : null))
  );

  const edgeSet = new Set<string>();
  const addUndirectedEdge = (uId: string, vId: string) => {
    const u = indexById.get(uId);
    const v = indexById.get(vId);
    if (u === undefined || v === undefined || u === v) return;
    const key = u < v ? `${u}:${v}` : `${v}:${u}`;
    if (edgeSet.has(key)) return;
    edgeSet.add(key);

    const w = round2(haversineKm(nodes[u].lat, nodes[u].lng, nodes[v].lat, nodes[v].lng) * ROAD_FACTOR);
    dist[u][v] = w;
    dist[v][u] = w;
    next[u][v] = v;
    next[v][u] = u;
  };

  for (const [uId, vId] of BASE_EDGES) {
    addUndirectedEdge(uId, vId);
  }

  // Ensure any dynamically added collection points or shelters connect to their 2 nearest nodes
  const degree = new Array<number>(V).fill(0);
  for (const key of edgeSet) {
    const [a, b] = key.split(':').map(Number);
    degree[a]++;
    degree[b]++;
  }
  for (let i = 0; i < V; i++) {
    if (degree[i] > 0) continue;
    const sorted = nodes
      .map((n, j) => ({
        j,
        id: n.id,
        d: haversineKm(nodes[i].lat, nodes[i].lng, n.lat, n.lng),
      }))
      .filter((x) => x.j !== i)
      .sort((a, b) => a.d - b.d)
      .slice(0, 2);
    for (const target of sorted) {
      addUndirectedEdge(nodes[i].id, target.id);
    }
  }

  // Floyd-Warshall All-Pairs Shortest Path: O(V^3)
  for (let k = 0; k < V; k++) {
    for (let i = 0; i < V; i++) {
      if (dist[i][k] === Infinity) continue;
      for (let j = 0; j < V; j++) {
        if (dist[k][j] === Infinity) continue;
        const candidate = dist[i][k] + dist[k][j];
        if (candidate < dist[i][j]) {
          dist[i][j] = candidate;
          next[i][j] = next[i][k];
        }
      }
    }
  }

  const computeMs = Math.max(0.01, Math.round((Date.now() - startMs) * 100) / 100);
  const info: RoutingGraphInfo = {
    algorithm: 'FLOYD_WARSHALL',
    nodeCount: V,
    edgeCount: edgeSet.size,
    computeMs,
  };

  const shortestDistanceKm = (fromId: string, toId: string): number => {
    const u = indexById.get(fromId);
    const v = indexById.get(toId);
    if (u === undefined || v === undefined) return Infinity;
    return round2(dist[u][v]);
  };

  const shortestPath = (fromId: string, toId: string) => {
    const u = indexById.get(fromId);
    const v = indexById.get(toId);
    if (u === undefined || v === undefined || next[u][v] === null) {
      return { distanceKm: Infinity, nodeIds: [], hops: [], coords: [] as [number, number][] };
    }
    const pathIdx: number[] = [u];
    let cur = u;
    let guard = 0;
    while (cur !== v && guard++ <= V) {
      const nxt = next[cur][v];
      if (nxt === null) break;
      pathIdx.push(nxt);
      cur = nxt;
    }
    const nodeIds = pathIdx.map((idx) => nodes[idx].id);
    const coords = pathIdx.map((idx) => [nodes[idx].lat, nodes[idx].lng] as [number, number]);
    // Human-readable intermediate corridor hops (junctions or pass-through stops)
    const hops = pathIdx.slice(1, -1).map((idx) => nodes[idx].name);
    return {
      distanceKm: round2(dist[u][v]),
      nodeIds,
      hops,
      coords,
    };
  };

  const nearestNodeId = (lat: number, lng: number): string => {
    let best = nodes[0];
    let bestD = Infinity;
    for (const n of nodes) {
      const d = haversineKm(lat, lng, n.lat, n.lng);
      if (d < bestD) {
        bestD = d;
        best = n;
      }
    }
    return best.id;
  };

  const distanceFromCoordsToNode = (lat: number, lng: number, targetId: string) => {
    const nearId = nearestNodeId(lat, lng);
    const nearNode = nodes[indexById.get(nearId)!];
    const snapKm = round2(haversineKm(lat, lng, nearNode.lat, nearNode.lng) * ROAD_FACTOR);
    if (nearId === targetId) {
      return {
        distanceKm: snapKm,
        hops: [] as string[],
        coords: [
          [lat, lng],
          [nearNode.lat, nearNode.lng],
        ] as [number, number][],
      };
    }
    const path = shortestPath(nearId, targetId);
    const distanceKm = path.distanceKm === Infinity ? snapKm : round2(snapKm + path.distanceKm);
    const coords: [number, number][] =
      snapKm > 0.05 ? [[lat, lng], ...path.coords] : [...path.coords];
    const hops = nearNode.kind === 'JUNCTION' ? [nearNode.name, ...path.hops] : path.hops;
    return { distanceKm, hops, coords };
  };

  const optimizeStops = (
    startLat: number,
    startLng: number,
    rawStopIds: string[]
  ): OptimizedRouteResult => {
    const uniqueStops = Array.from(new Set(rawStopIds)).filter((id) => indexById.has(id));
    if (uniqueStops.length === 0) {
      return {
        orderedStopIds: [],
        totalDistanceKm: 0,
        totalEtaMinutes: 0,
        legs: [],
        routePolyline: [[startLat, startLng]],
      };
    }

    const startNodeId = nearestNodeId(startLat, startLng);
    const startSnapKm = round2(
      haversineKm(
        startLat,
        startLng,
        nodes[indexById.get(startNodeId)!].lat,
        nodes[indexById.get(startNodeId)!].lng
      ) * ROAD_FACTOR
    );

    // 1. Greedy nearest-next initialization using Floyd-Warshall APSP matrix
    const remaining = new Set(uniqueStops);
    const ordered: string[] = [];
    let currentId = startNodeId;
    while (remaining.size > 0) {
      let bestId = '';
      let bestD = Infinity;
      for (const candidate of remaining) {
        const d = currentId === candidate ? 0 : shortestDistanceKm(currentId, candidate);
        if (d < bestD) {
          bestD = d;
          bestId = candidate;
        }
      }
      ordered.push(bestId);
      remaining.delete(bestId);
      currentId = bestId;
    }

    // 2. 2-opt swap refinement (exact optimum for small city stop counts)
    const routeCost = (seq: string[]): number => {
      let total = startNodeId === seq[0] ? startSnapKm : startSnapKm + shortestDistanceKm(startNodeId, seq[0]);
      for (let i = 0; i < seq.length - 1; i++) {
        total += shortestDistanceKm(seq[i], seq[i + 1]);
      }
      return total;
    };

    if (ordered.length >= 3) {
      let improved = true;
      let iter = 0;
      while (improved && iter++ < 25) {
        improved = false;
        const curBest = routeCost(ordered);
        for (let i = 0; i < ordered.length - 1; i++) {
          for (let j = i + 1; j < ordered.length; j++) {
            const candidate = [
              ...ordered.slice(0, i),
              ...ordered.slice(i, j + 1).reverse(),
              ...ordered.slice(j + 1),
            ];
            if (routeCost(candidate) + 0.01 < curBest) {
              ordered.splice(0, ordered.length, ...candidate);
              improved = true;
              break;
            }
          }
          if (improved) break;
        }
      }
    }

    // 3. Reconstruct corridor hops & polyline coordinates
    const legs: OptimizedLeg[] = [];
    const routePolyline: [number, number][] = [];
    let totalDistanceKm = 0;
    let totalEtaMins = 0;

    for (let i = 0; i < ordered.length; i++) {
      const stopId = ordered[i];
      if (i === 0) {
        const firstLeg = distanceFromCoordsToNode(startLat, startLng, stopId);
        const legEta = etaMinutes(firstLeg.distanceKm);
        legs.push({
          toStopId: stopId,
          distanceKm: firstLeg.distanceKm,
          etaMinutes: legEta,
          corridorHops: firstLeg.hops,
          pathCoords: firstLeg.coords,
        });
        totalDistanceKm += firstLeg.distanceKm;
        totalEtaMins += legEta;
        for (const coord of firstLeg.coords) {
          routePolyline.push(coord);
        }
      } else {
        const prevStopId = ordered[i - 1];
        const seg = shortestPath(prevStopId, stopId);
        const legEta = etaMinutes(seg.distanceKm);
        legs.push({
          toStopId: stopId,
          distanceKm: seg.distanceKm,
          etaMinutes: legEta,
          corridorHops: seg.hops,
          pathCoords: seg.coords,
        });
        totalDistanceKm += seg.distanceKm;
        totalEtaMins += legEta;
        for (const coord of seg.coords.slice(1)) {
          routePolyline.push(coord);
        }
      }
    }

    return {
      orderedStopIds: ordered,
      totalDistanceKm: round2(totalDistanceKm),
      totalEtaMinutes: totalEtaMins,
      legs,
      routePolyline,
    };
  };

  const computeDetourKm = (
    startLat: number,
    startLng: number,
    currentStopIds: string[],
    replacedStopId: string,
    candidateStopId: string
  ): DetourAnalysis => {
    const direct = distanceFromCoordsToNode(startLat, startLng, candidateStopId);
    const otherStops = Array.from(new Set(currentStopIds.filter((id) => id !== replacedStopId)));

    if (otherStops.includes(candidateStopId)) {
      return {
        detourKm: 0,
        alreadyOnRoute: true,
        roadDistanceKm: direct.distanceKm,
        corridorHops: direct.hops,
      };
    }

    const baseRoute = optimizeStops(startLat, startLng, otherStops);
    const withCandidate = optimizeStops(startLat, startLng, [...otherStops, candidateStopId]);
    const detourKm = Math.max(0, round2(withCandidate.totalDistanceKm - baseRoute.totalDistanceKm));

    return {
      detourKm,
      alreadyOnRoute: false,
      roadDistanceKm: direct.distanceKm,
      corridorHops: direct.hops,
    };
  };

  return {
    nodes,
    dist,
    next,
    info,
    shortestDistanceKm,
    shortestPath,
    nearestNodeId,
    distanceFromCoordsToNode,
    optimizeStops,
    computeDetourKm,
  };
}
