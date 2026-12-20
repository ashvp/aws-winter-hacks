import type { ShelterWithRequests, WeatherAlert } from '@blanket-run/shared';

const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
const weatherCache = new Map<string, { alert: WeatherAlert; expiresAt: number }>();

interface OpenMeteoResponse {
  utc_offset_seconds?: number;
  hourly?: {
    time?: string[];
    temperature_2m?: number[];
  };
}

function emptyWeather(): WeatherAlert {
  return {
    overnightLowC: null,
    isColdWave: false,
    coldBoost: false,
    summary: null,
  };
}

export function extractOvernightLow(data: OpenMeteoResponse | null, now = Date.now()): number | null {
  const offset = data?.utc_offset_seconds;
  const times = data?.hourly?.time;
  const temps = data?.hourly?.temperature_2m;
  if (!Number.isFinite(offset) || !Array.isArray(times) || !Array.isArray(temps)) {
    return null;
  }

  const local = new Date(now + (offset as number) * 1000);
  const start = new Date(local);
  start.setUTCHours(local.getUTCHours() < 6 ? local.getUTCHours() : 18, 0, 0, 0);
  const end = new Date(start);
  end.setUTCHours(start.getUTCHours() === 18 ? 30 : 6, 0, 0, 0);

  const from = start.toISOString().slice(0, 16);
  const until = end.toISOString().slice(0, 16);

  let minTemp: number | null = null;
  for (let i = 0; i < times.length; i++) {
    const t = times[i];
    const temp = temps[i];
    if (t >= from && t < until && Number.isFinite(temp)) {
      if (minTemp === null || temp < minTemp) {
        minTemp = temp;
      }
    }
  }
  return minTemp !== null ? Math.round(minTemp * 10) / 10 : null;
}

export async function getOvernightLow(
  lat: number,
  lng: number,
  fetchImpl?: typeof fetch
): Promise<WeatherAlert> {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return emptyWeather();
  }

  // Skip external network calls in memory/test mode unless a mock fetchImpl is provided
  if (
    !fetchImpl &&
    (process.env.USE_MEMORY_STORES === '1' || process.env.DISABLE_WEATHER === '1')
  ) {
    return emptyWeather();
  }

  // Round to 2 decimals so we never leak exact shelter coordinates to Open-Meteo
  const latKey = lat.toFixed(2);
  const lngKey = lng.toFixed(2);
  const cacheKey = `${latKey},${lngKey}`;
  const now = Date.now();

  if (!fetchImpl) {
    const cached = weatherCache.get(cacheKey);
    if (cached && now < cached.expiresAt) {
      return cached.alert;
    }
  }

  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${latKey}&longitude=${lngKey}` +
    `&hourly=temperature_2m&timezone=auto&forecast_days=2`;

  try {
    const f = fetchImpl ?? fetch;
    const res = await f(url, { signal: AbortSignal.timeout(1500) });
    if (!res.ok) return emptyWeather();
    const json = (await res.json()) as OpenMeteoResponse;
    const low = extractOvernightLow(json, now);
    if (low === null) return emptyWeather();

    const alert: WeatherAlert = {
      overnightLowC: low,
      isColdWave: low <= 8,
      coldBoost: low <= 10,
      summary: `${Math.round(low)}°C tonight`,
    };

    if (!fetchImpl) {
      if (weatherCache.size >= 200) {
        const oldestKey = weatherCache.keys().next().value;
        if (oldestKey) weatherCache.delete(oldestKey);
      }
      weatherCache.set(cacheKey, { alert, expiresAt: now + CACHE_TTL_MS });
    }
    return alert;
  } catch {
    return emptyWeather();
  }
}

export async function enrichSheltersWithWeather(
  shelters: ShelterWithRequests[]
): Promise<ShelterWithRequests[]> {
  return Promise.all(
    shelters.map(async (shelter) => ({
      ...shelter,
      weather: await getOvernightLow(shelter.lat, shelter.lng),
    }))
  );
}
