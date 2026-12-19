import {
  GeoRoutesClient,
  CalculateRoutesCommand,
  type RouteLeg,
} from '@aws-sdk/client-geo-routes';
import type {
  LocationMapConfig,
  NavigationLeg,
  NavigationManeuver,
  NavigationRoute,
  NavigationStep,
  NavigationTravelMode,
} from '@blanket-run/shared';
import { etaMinutes, haversineKm } from '@blanket-run/shared';
import { getConfig } from '../config.js';
import { getAllActiveLocations } from '../db/gpsStore.js';
import { AppError } from '../errors.js';
import { buildVolunteerTrips, listClaims } from './claimService.js';
import { buildRoutingNetwork } from './routingService.js';

export interface RouteStopInput {
  id: string;
  name: string;
  kind: 'HUB_PICKUP' | 'SHELTER_DROP';
  lat: number;
  lng: number;
}

let geoRoutesClient: GeoRoutesClient | null = null;

function getGeoRoutesClient(): GeoRoutesClient {
  if (!geoRoutesClient) {
    const cfg = getConfig();
    geoRoutesClient = new GeoRoutesClient({ region: cfg.awsRegion });
  }
  return geoRoutesClient;
}

export function getLocationMapConfig(): LocationMapConfig {
  const cfg = getConfig();
  if (cfg.awsLocationApiKey) {
    const style = encodeURIComponent(cfg.awsLocationMapStyle);
    const key = encodeURIComponent(cfg.awsLocationApiKey);
    return {
      provider: 'AMAZON_LOCATION_MAPS',
      region: cfg.awsRegion,
      mapStyle: cfg.awsLocationMapStyle,
      styleUrl: `https://maps.geo.${cfg.awsRegion}.amazonaws.com/v2/styles/${style}/descriptor?key=${key}&color-scheme=Dark`,
    };
  }
  return {
    provider: 'MAPLIBRE_LOCAL_FALLBACK',
    region: cfg.awsRegion,
    mapStyle: 'DarkRasterFallback',
    styleUrl: null,
  };
}

export function getLocationMode(): 'amazon-location' | 'local-fallback' {
  const cfg = getConfig();
  return cfg.awsLocationApiKey || cfg.awsLocationRoutesEnabled ? 'amazon-location' : 'local-fallback';
}

function mapStepTypeToManeuver(
  rawType?: string,
  instruction?: string
): NavigationManeuver {
  const t = (rawType ?? '').toLowerCase();
  const instr = (instruction ?? '').toLowerCase();
  if (t.includes('roundabout')) return 'ROUNDABOUT';
  if (t.includes('uturn') || t.includes('left') || instr.includes('turn left')) return 'TURN_LEFT';
  if (t.includes('right') || instr.includes('turn right')) return 'TURN_RIGHT';
  if (t.includes('arrive') || instr.includes('arrive')) return 'ARRIVE';
  if (t.includes('depart') || instr.includes('head ')) return 'DEPART';
  return 'STRAIGHT';
}

function avgSpeedForMode(mode: NavigationTravelMode): number {
  if (mode === 'Walking') return 5;
  if (mode === 'Scooter') return 26;
  return 22;
}

function toAwsTravelMode(mode: NavigationTravelMode): 'Car' | 'Scooter' | 'Pedestrian' {
  if (mode === 'Walking') return 'Pedestrian';
  if (mode === 'Scooter') return 'Scooter';
  return 'Car';
}

function parseAwsLegs(
  legs: RouteLeg[],
  stops: RouteStopInput[]
): { parsedLegs: NavigationLeg[]; geometry: [number, number][]; totalKm: number; totalMins: number } {
  const parsedLegs: NavigationLeg[] = [];
  const geometry: [number, number][] = [];
  let totalDistM = 0;
  let totalDurSec = 0;

  legs.forEach((leg, idx) => {
    const stop = stops[idx] ?? stops[stops.length - 1];
    const details = leg.VehicleLegDetails ?? leg.PedestrianLegDetails;
    const summary = details?.Summary?.Overview;
    const distM = Number(summary?.Distance ?? 0);
    const durSec = Number(summary?.Duration ?? 0);
    totalDistM += distM;
    totalDurSec += durSec;

    // AWS Geo Routes Simple geometry uses [lng, lat]; convert to [lat, lng]
    const lineString = (leg.Geometry?.LineString ?? []) as Array<[number, number]>;
    lineString.forEach((pt, ptIdx) => {
      if (idx > 0 && ptIdx === 0) return;
      geometry.push([pt[1], pt[0]]);
    });

    const rawSteps = details?.TravelSteps ?? [];
    const steps: NavigationStep[] = rawSteps.map((s) => {
      const offset = typeof s.GeometryOffset === 'number' ? s.GeometryOffset : 0;
      const coord = lineString[Math.min(offset, Math.max(0, lineString.length - 1))];
      const nextRoad =
        s.NextRoad?.RoadName?.[0]?.Value ?? s.CurrentRoad?.RoadName?.[0]?.Value ?? undefined;
      const instruction =
        s.Instruction?.trim() ||
        (nextRoad ? `Continue onto ${nextRoad}` : 'Continue along route');
      return {
        instruction,
        roadName: nextRoad,
        distanceM: Math.round(Number(s.Distance ?? 0)),
        durationSec: Math.round(Number(s.Duration ?? 0)),
        maneuver: mapStepTypeToManeuver(s.Type, instruction),
        lat: coord ? coord[1] : stop.lat,
        lng: coord ? coord[0] : stop.lng,
      };
    });

    steps.push({
      instruction: `Arrive at ${stop.kind === 'HUB_PICKUP' ? 'Hub' : `Stop ${idx + 1}`}: ${stop.name}`,
      distanceM: 0,
      durationSec: 0,
      maneuver: 'ARRIVE',
      lat: stop.lat,
      lng: stop.lng,
    });

    parsedLegs.push({
      stopNumber: idx + 1,
      targetId: stop.id,
      targetName: stop.name,
      kind: stop.kind,
      distanceKm: Math.round((distM / 1000) * 100) / 100,
      durationMinutes: Math.max(1, Math.round(durSec / 60)),
      steps,
    });
  });

  return {
    parsedLegs,
    geometry,
    totalKm: Math.round((totalDistM / 1000) * 100) / 100,
    totalMins: Math.max(1, Math.round(totalDurSec / 60)),
  };
}

function estimateBearingTurn(
  a: [number, number],
  b: [number, number],
  c: [number, number]
): NavigationManeuver {
  const b1 = Math.atan2(b[1] - a[1], b[0] - a[0]);
  const b2 = Math.atan2(c[1] - b[1], c[0] - b[0]);
  let delta = ((b2 - b1) * 180) / Math.PI;
  while (delta > 180) delta -= 360;
  while (delta < -180) delta += 360;
  if (Math.abs(delta) < 22) return 'STRAIGHT';
  return delta > 0 ? 'TURN_LEFT' : 'TURN_RIGHT';
}

async function buildFallbackNavigationRoute(input: {
  originLat: number;
  originLng: number;
  stops: RouteStopInput[];
  travelMode: NavigationTravelMode;
}): Promise<NavigationRoute> {
  const network = await buildRoutingNetwork();
  const speedKmh = avgSpeedForMode(input.travelMode);
  const geometry: [number, number][] = [];
  const legs: NavigationLeg[] = [];
  let totalKm = 0;
  let totalMins = 0;

  let curLat = input.originLat;
  let curLng = input.originLng;
  let curNodeId = network.nearestNodeId(curLat, curLng);

  input.stops.forEach((stop, idx) => {
    const seg =
      idx === 0
        ? network.distanceFromCoordsToNode(curLat, curLng, stop.id)
        : network.shortestPath(curNodeId, stop.id);

    const coords: [number, number][] =
      seg.coords.length >= 2
        ? seg.coords
        : [
            [curLat, curLng],
            [stop.lat, stop.lng],
          ];

    // Append polyline without duplicating seam points
    coords.forEach((pt, ptIdx) => {
      if (idx > 0 && ptIdx === 0) return;
      geometry.push(pt);
    });

    const legKm =
      Number.isFinite(seg.distanceKm) && seg.distanceKm > 0
        ? seg.distanceKm
        : Math.max(0.1, haversineKm(curLat, curLng, stop.lat, stop.lng) * 1.22);
    const legMins = etaMinutes(legKm, speedKmh);
    totalKm += legKm;
    totalMins += legMins;

    const steps: NavigationStep[] = [];
    for (let i = 0; i < coords.length - 1; i++) {
      const from = coords[i];
      const to = coords[i + 1];
      const stepKm = haversineKm(from[0], from[1], to[0], to[1]) * 1.22;
      const stepDistM = Math.max(50, Math.round(stepKm * 1000));
      const stepDurSec = Math.max(15, Math.round((stepKm / speedKmh) * 3600));
      const hopName = seg.hops[i] ?? (i === coords.length - 2 ? stop.name : 'Ring Road Corridor');

      let maneuver: NavigationManeuver = 'STRAIGHT';
      let instruction = `Continue toward ${hopName}`;
      if (i === 0) {
        maneuver = 'DEPART';
        instruction =
          idx === 0
            ? `Depart toward ${hopName}`
            : `Leave ${input.stops[idx - 1].name} toward ${hopName}`;
      } else if (i > 0 && i < coords.length - 1) {
        maneuver = estimateBearingTurn(coords[i - 1], from, to);
        const turnWord =
          maneuver === 'TURN_LEFT'
            ? 'Turn left onto'
            : maneuver === 'TURN_RIGHT'
              ? 'Turn right onto'
              : 'Continue along';
        instruction = `${turnWord} ${hopName} corridor`;
      }

      steps.push({
        instruction,
        roadName: hopName,
        distanceM: stepDistM,
        durationSec: stepDurSec,
        maneuver,
        lat: from[0],
        lng: from[1],
      });
    }

    steps.push({
      instruction:
        stop.kind === 'HUB_PICKUP'
          ? `Arrive at Hub: ${stop.name} (scan bundle QR)`
          : `Arrive at Stop ${idx + 1}: ${stop.name} (scan Door QR)`,
      distanceM: 0,
      durationSec: 0,
      maneuver: 'ARRIVE',
      lat: stop.lat,
      lng: stop.lng,
    });

    legs.push({
      stopNumber: idx + 1,
      targetId: stop.id,
      targetName: stop.name,
      kind: stop.kind,
      distanceKm: Math.round(legKm * 100) / 100,
      durationMinutes: legMins,
      steps,
    });

    curLat = stop.lat;
    curLng = stop.lng;
    curNodeId = stop.id;
  });

  return {
    provider: 'FLOYD_WARSHALL_FALLBACK',
    travelMode: input.travelMode,
    originLat: input.originLat,
    originLng: input.originLng,
    totalDistanceKm: Math.round(totalKm * 100) / 100,
    totalDurationMinutes: totalMins,
    geometry,
    legs,
    computedAt: new Date().toISOString(),
  };
}

export async function calculateNavigationRoute(input: {
  originLat: number;
  originLng: number;
  stops: RouteStopInput[];
  travelMode?: NavigationTravelMode;
}): Promise<NavigationRoute> {
  if (input.stops.length === 0) {
    throw new AppError(400, 'At least one destination stop is required for navigation.');
  }

  const travelMode: NavigationTravelMode = input.travelMode ?? 'Car';
  const cfg = getConfig();

  if (cfg.awsLocationRoutesEnabled) {
    try {
      const last = input.stops[input.stops.length - 1];
      const waypoints = input.stops.slice(0, -1).map((s) => ({
        Position: [s.lng, s.lat] as [number, number],
      }));

      const cmd = new CalculateRoutesCommand({
        Origin: [input.originLng, input.originLat],
        Destination: [last.lng, last.lat],
        ...(waypoints.length > 0 ? { Waypoints: waypoints } : {}),
        TravelMode: toAwsTravelMode(travelMode),
        LegGeometryFormat: 'Simple',
        LegAdditionalFeatures: ['TravelStepInstructions', 'Summary'],
        TravelStepType: 'Default',
        ...(cfg.awsLocationApiKey ? { Key: cfg.awsLocationApiKey } : {}),
      });

      const res = await getGeoRoutesClient().send(cmd);
      const primary = res.Routes?.[0];
      if (primary?.Legs && primary.Legs.length > 0) {
        const parsed = parseAwsLegs(primary.Legs, input.stops);
        if (parsed.geometry.length >= 2) {
          return {
            provider: 'AMAZON_LOCATION_ROUTES',
            travelMode,
            originLat: input.originLat,
            originLng: input.originLng,
            totalDistanceKm: parsed.totalKm,
            totalDurationMinutes: parsed.totalMins,
            geometry: parsed.geometry,
            legs: parsed.parsedLegs,
            computedAt: new Date().toISOString(),
          };
        }
      }
    } catch (err) {
      console.warn(
        '[Amazon Location Routes] Falling back to Floyd-Warshall local navigation:',
        err instanceof Error ? err.message : err
      );
    }
  }

  return buildFallbackNavigationRoute({
    originLat: input.originLat,
    originLng: input.originLng,
    stops: input.stops,
    travelMode,
  });
}

export async function getVolunteerNavigationRoute(
  volunteerId: string,
  travelMode: NavigationTravelMode = 'Car'
): Promise<NavigationRoute> {
  const [claims, activeLocations] = await Promise.all([listClaims(), getAllActiveLocations()]);
  const { trips } = await buildVolunteerTrips(claims, activeLocations);
  const trip = trips.find((t) => t.volunteerId === volunteerId);

  if (!trip || trip.stops.length === 0) {
    throw new AppError(404, `No active stops found for volunteer ${volunteerId}.`);
  }

  const hasInTransit = trip.stops.some((s) => s.claims.some((c) => Boolean(c.pickedUpAt)));
  const stops: RouteStopInput[] = [];

  if (!hasInTransit) {
    // Include hub pickup stop(s) before shelter drops when bundles are still RESERVED at hubs
    const seenHubs = new Set<string>();
    for (const s of trip.stops) {
      for (const c of s.claims) {
        if (
          c.collectionPointId &&
          !seenHubs.has(c.collectionPointId) &&
          c.collectionPointLat != null &&
          c.collectionPointLng != null
        ) {
          seenHubs.add(c.collectionPointId);
          stops.push({
            id: c.collectionPointId,
            name: c.collectionPointName ?? c.collectionPointId,
            kind: 'HUB_PICKUP',
            lat: c.collectionPointLat,
            lng: c.collectionPointLng,
          });
        }
      }
    }
  }

  for (const s of trip.stops) {
    stops.push({
      id: s.shelterId,
      name: s.shelterName,
      kind: 'SHELTER_DROP',
      lat: s.lat,
      lng: s.lng,
    });
  }

  return calculateNavigationRoute({
    originLat: trip.currentLat,
    originLng: trip.currentLng,
    stops,
    travelMode,
  });
}
