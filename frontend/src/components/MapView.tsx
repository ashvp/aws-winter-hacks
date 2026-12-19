import { useEffect, useRef } from 'react';
import maplibregl from 'maplibre-gl';
import type {
  Claim,
  CollectionPoint,
  GpsPing,
  LocationMapConfig,
  NavigationRoute,
  ShelterWithRequests,
  VolunteerTrip,
} from '@blanket-run/shared';

interface MapViewProps {
  collectionPoints: CollectionPoint[];
  shelters: ShelterWithRequests[];
  activeClaims: Claim[];
  trips: VolunteerTrip[];
  locationConfig: LocationMapConfig;
  navigationRoute: NavigationRoute | null;
  activeLocations: GpsPing[];
  trails: Record<string, GpsPing[]>;
  fullHeight?: boolean;
}

const FALLBACK_RASTER_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {
    cartoDark: {
      type: 'raster',
      tiles: [
        'https://a.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png',
        'https://b.basemaps.cartocdn.com/dark_all/{z}/{x}/{y}@2x.png',
      ],
      tileSize: 256,
      attribution: '&copy; OpenStreetMap &copy; CARTO',
    },
  },
  layers: [
    {
      id: 'carto-dark-layer',
      type: 'raster',
      source: 'cartoDark',
      minzoom: 0,
      maxzoom: 19,
    },
  ],
};

function createMarkerEl(html: string): HTMLDivElement {
  const el = document.createElement('div');
  el.innerHTML = html;
  el.style.cursor = 'pointer';
  return el;
}

function toLineFeatureCollection(
  lines: Array<{ coords: [number, number][]; color: string; width: number; dashed?: boolean }>
): GeoJSON.FeatureCollection<GeoJSON.LineString> {
  return {
    type: 'FeatureCollection',
    features: lines
      .filter((l) => l.coords.length >= 2)
      .map((l) => ({
        type: 'Feature',
        properties: { color: l.color, width: l.width, dashed: Boolean(l.dashed) },
        geometry: {
          type: 'LineString',
          // MapLibre GeoJSON uses [lng, lat]
          coordinates: l.coords.map(([lat, lng]) => [lng, lat]),
        },
      })),
  };
}

export function MapView({
  collectionPoints,
  shelters,
  activeClaims,
  trips,
  locationConfig,
  navigationRoute,
  activeLocations,
  trails,
  fullHeight = false,
}: MapViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const markersRef = useRef<maplibregl.Marker[]>([]);
  const styleLoadedRef = useRef(false);
  const fittedRouteKeyRef = useRef<string | null>(null);

  const resolvedStyle: string | maplibregl.StyleSpecification =
    locationConfig.provider === 'AMAZON_LOCATION_MAPS' && locationConfig.styleUrl
      ? locationConfig.styleUrl
      : FALLBACK_RASTER_STYLE;

  const ensureLineLayers = (map: maplibregl.Map) => {
    if (!map.getSource('br-lines')) {
      map.addSource('br-lines', {
        type: 'geojson',
        data: { type: 'FeatureCollection', features: [] },
      });
    }
    if (!map.getLayer('br-lines-dashed')) {
      map.addLayer({
        id: 'br-lines-dashed',
        type: 'line',
        source: 'br-lines',
        filter: ['==', ['get', 'dashed'], true],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': ['get', 'width'],
          'line-dasharray': [2.5, 2],
          'line-opacity': 0.85,
        },
      });
    }
    if (!map.getLayer('br-lines-solid')) {
      map.addLayer({
        id: 'br-lines-solid',
        type: 'line',
        source: 'br-lines',
        filter: ['==', ['get', 'dashed'], false],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: {
          'line-color': ['get', 'color'],
          'line-width': ['get', 'width'],
          'line-opacity': 0.95,
        },
      });
    }
  };

  // Initialize MapLibre GL map
  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: resolvedStyle,
      center: [77.215, 28.625], // [lng, lat] Delhi NCR
      zoom: 11.6,
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: true }), 'top-right');
    map.on('load', () => {
      styleLoadedRef.current = true;
      ensureLineLayers(map);
    });
    mapRef.current = map;

    return () => {
      styleLoadedRef.current = false;
      markersRef.current.forEach((m) => m.remove());
      markersRef.current = [];
      map.remove();
      mapRef.current = null;
    };
  }, [locationConfig.provider, locationConfig.styleUrl]);

  // Sync markers & route polylines
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    // Clear old markers
    markersRef.current.forEach((m) => m.remove());
    markersRef.current = [];

    const addMarker = (lng: number, lat: number, html: string, popupHtml: string) => {
      const marker = new maplibregl.Marker({ element: createMarkerEl(html) })
        .setLngLat([lng, lat])
        .setPopup(new maplibregl.Popup({ offset: 16 }).setHTML(popupHtml))
        .addTo(map);
      markersRef.current.push(marker);
    };

    // Collection Points (Amber Hubs)
    for (const cp of collectionPoints) {
      const avail = cp.summary?.availableBundles ?? 0;
      addMarker(
        cp.lng,
        cp.lat,
        `<div style="background:#f59e0b;color:#0f172a;width:30px;height:30px;border-radius:10px;border:2px solid #fef3c7;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:12px;box-shadow:0 4px 12px rgba(0,0,0,0.5)">H${avail}</div>`,
        `<div style="font-size:12px;line-height:1.4"><strong>${cp.name}</strong><br/>${avail} available bundle(s)<br/>${cp.address}</div>`
      );
    }

    // Shelters (Urgency color-coded)
    for (const s of shelters) {
      const openReq = s.requests.find((r) => r.status === 'OPEN' || r.status === 'PARTIAL');
      const color =
        openReq?.urgency === 'CRITICAL'
          ? '#f43f5e'
          : openReq?.urgency === 'HIGH'
            ? '#fb923c'
            : '#38bdf8';
      const remText = openReq
        ? `Needs: ${openReq.remaining.blankets}B · ${openReq.remaining.adultJackets}AJ · ${openReq.remaining.kidsJackets}KJ`
        : 'All requests fulfilled';
      addMarker(
        s.lng,
        s.lat,
        `<div style="background:${color};color:#fff;width:28px;height:28px;border-radius:9999px;border:2px solid #fff;display:flex;align-items:center;justify-content:center;font-weight:800;font-size:12px;box-shadow:0 4px 12px rgba(0,0,0,0.5)">S</div>`,
        `<div style="font-size:12px;line-height:1.4"><strong>${s.name}</strong><br/>${remText}<br/>Door QR: <code>${s.doorQrCode}</code></div>`
      );
    }

    // Numbered Stop badges from Floyd-Warshall trips
    for (const trip of trips) {
      for (const stop of trip.stops) {
        const stopColor = stop.hasRerouteAlert ? '#f43f5e' : '#38bdf8';
        addMarker(
          stop.lng,
          stop.lat,
          `<div style="transform:translate(14px,-14px);background:${stopColor};color:#0f172a;width:20px;height:20px;border-radius:9999px;border:2px solid #fff;display:flex;align-items:center;justify-content:center;font-weight:900;font-size:10px;box-shadow:0 2px 6px rgba(0,0,0,0.55)">${stop.stopNumber}</div>`,
          `<div style="font-size:12px;line-height:1.4"><strong>Stop ${stop.stopNumber}: ${stop.shelterName}</strong><br/>${trip.volunteerName} · ${stop.claims.length} bundle(s)<br/>${stop.legDistanceKm} km road · ~${stop.legEtaMinutes} min${
            stop.corridorHops.length > 0 ? `<br/>via ${stop.corridorHops.join(' → ')}` : ''
          }</div>`
        );
      }
    }

    // Live vehicle GPS markers
    const locMap = new Map(activeLocations.map((l) => [l.claimId, l]));
    for (const claim of activeClaims) {
      if (claim.status !== 'IN_TRANSIT' && claim.status !== 'REROUTE_NEEDED') continue;
      const loc = locMap.get(claim.id);
      const vLat = loc?.lat ?? claim.lastLat;
      const vLng = loc?.lng ?? claim.lastLng;
      if (vLat != null && vLng != null) {
        const dotColor = claim.status === 'REROUTE_NEEDED' ? '#f43f5e' : '#10b981';
        addMarker(
          vLng,
          vLat,
          `<div style="position:relative;width:24px;height:24px;display:flex;align-items:center;justify-content:center">
             <span class="gps-pulse" style="position:absolute;inset:-4px;border-radius:9999px;background:${dotColor};opacity:0.45"></span>
             <span style="width:16px;height:16px;border-radius:9999px;background:${dotColor};border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,0.6)"></span>
           </div>`,
          `<div style="font-size:12px;line-height:1.4"><strong>${claim.volunteerName}</strong> (${claim.bundleShortCode})<br/>Status: ${claim.status}<br/>To: ${claim.targetShelterName}<br/>Source: ${loc?.source ?? 'LAST_KNOWN'}</div>`
        );
      }
    }

    // Build GeoJSON line layers
    const lines: Array<{ coords: [number, number][]; color: string; width: number; dashed?: boolean }> = [];

    for (const trip of trips) {
      if (trip.routePolyline.length >= 2) {
        lines.push({
          coords: trip.routePolyline,
          color: trip.hasRerouteAlert ? '#fb7185' : '#f59e0b',
          width: 3,
          dashed: true,
        });
      }
    }

    for (const claim of activeClaims) {
      if (claim.status !== 'IN_TRANSIT' && claim.status !== 'REROUTE_NEEDED') continue;
      const trail = trails[claim.id] ?? [];
      if (trail.length >= 2) {
        lines.push({
          coords: trail.map((p) => [p.lat, p.lng]),
          color: claim.status === 'REROUTE_NEEDED' ? '#f43f5e' : '#14b8a6',
          width: 3.5,
          dashed: false,
        });
      }
    }

    // Highlighted Turn-by-Turn Amazon Location Navigation Route
    if (navigationRoute && navigationRoute.geometry.length >= 2) {
      lines.push({
        coords: navigationRoute.geometry,
        color: '#38bdf8',
        width: 5.5,
        dashed: false,
      });
    }

    const applyLines = () => {
      ensureLineLayers(map);
      const src = map.getSource('br-lines') as maplibregl.GeoJSONSource | undefined;
      src?.setData(toLineFeatureCollection(lines));
    };

    if (styleLoadedRef.current) {
      applyLines();
    } else {
      map.once('load', applyLines);
    }

    // Fit bounds cleanly when a new navigation route is activated
    if (navigationRoute && navigationRoute.geometry.length >= 2) {
      const routeKey = `${navigationRoute.computedAt}:${navigationRoute.legs.length}`;
      if (fittedRouteKeyRef.current !== routeKey) {
        fittedRouteKeyRef.current = routeKey;
        const bounds = new maplibregl.LngLatBounds();
        for (const [lat, lng] of navigationRoute.geometry) {
          bounds.extend([lng, lat]);
        }
        map.fitBounds(bounds, { padding: 52, maxZoom: 15, duration: 700 });
      }
    } else {
      fittedRouteKeyRef.current = null;
    }
  }, [collectionPoints, shelters, activeClaims, trips, navigationRoute, activeLocations, trails]);

  return (
    <div
      ref={containerRef}
      className={
        fullHeight
          ? 'h-full w-full'
          : 'h-[380px] w-full rounded-2xl border border-white/10 overflow-hidden'
      }
    />
  );
}
