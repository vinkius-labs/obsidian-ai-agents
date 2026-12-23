/**
 * THE MAP'S HOST LOOKUPS: the two network calls a live map makes, on the
 * plugin's Node side through `requestUrl` (the same surface http.ts rides). The
 * map renderer stays DOM-and-geometry only; the host supplies a place name to
 * coordinates (Nominatim) and a route to its street geometry (OSRM). Both answer
 * null on any failure, so a map simply leaves the place out — the graceful
 * contract the renderer reads. Nominatim's terms ask for one request per second
 * and an identifying User-Agent, so name lookups run through a serial gate.
 */

import { requestUrl, type RequestUrlResponse } from 'obsidian';
import { GEO_USER_AGENT } from '../config';
import { buildGeocodeUrl, buildRouteUrl } from './domain/map-geometry';
import type { MapRoute } from './canonical/map';
import type { MapPoint } from './domain/types';

/** The seconds Nominatim's usage policy allows between requests. */
const NOMINATIM_MIN_INTERVAL_MS = 1_100;
/** How long a lookup may run before it is dropped (a slow tile is a blank tile). */
const LOOKUP_DEADLINE_MS = 8_000;
const ROUTE_DEADLINE_MS = 10_000;

function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => {
      reject(new Error('lookup deadline'));
    }, ms);
    promise.then(
      (value) => { window.clearTimeout(timer); resolve(value); },
      (error: unknown) => { window.clearTimeout(timer); reject(error instanceof Error ? error : new Error(String(error))); },
    );
  });
}

/** The serial gate: Nominatim answers one request per second, so a name lookup
 * waits its turn behind the last one rather than racing it. */
let tail: Promise<void> = Promise.resolve();
let lastCallAt = 0;
function serial<T>(run: () => Promise<T>): Promise<T> {
  const next = tail.then(async (): Promise<T> => {
    const wait = Math.max(0, lastCallAt + NOMINATIM_MIN_INTERVAL_MS - Date.now());
    if (wait > 0) await new Promise((resolve) => { window.setTimeout(resolve, wait); });
    lastCallAt = Date.now();
    return run();
  });
  // The queue survives a rejected lookup: the next caller is not stuck behind a
  // failure, it just runs after it.
  tail = next.then(() => undefined, () => undefined);
  return next;
}

function geoHeaders(): Record<string, string> {
  return { Accept: 'application/json', 'User-Agent': GEO_USER_AGENT };
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === 'string' && value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/** The first Nominatim result as coordinates, or null (out of range, no row). */
function firstResult(body: unknown): MapPoint | null {
  if (!Array.isArray(body) || body.length === 0) return null;
  const rows: unknown[] = body;
  const first = rows[0];
  if (first === null || typeof first !== 'object') return null;
  const row = first as { lat?: unknown; lon?: unknown };
  const lat = numberOrNull(row.lat);
  const lng = numberOrNull(row.lon);
  if (lat === null || lng === null) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

/** A place name to coordinates (Nominatim), one request per second. */
export async function resolvePlace(query: string): Promise<MapPoint | null> {
  const trimmed = query.trim();
  if (trimmed === '') return null;
  try {
    const response = await withDeadline(
      serial(() => requestUrl({
        url: buildGeocodeUrl(trimmed),
        method: 'GET',
        headers: geoHeaders(),
        throw: false,
      })),
      LOOKUP_DEADLINE_MS,
    );
    if (response.status >= 400) return null;
    return firstResult(response.json);
  } catch {
    return null;
  }
}

/** The street geometry of a resolved route, as [lat, lng] pairs (OSRM). */
export async function routeGeometry(
  route: MapRoute,
): Promise<readonly (readonly [number, number])[] | null> {
  const coords = route.waypoints.filter(
    (waypoint): waypoint is MapPoint & { lat: number; lng: number } =>
      typeof waypoint.lat === 'number' && typeof waypoint.lng === 'number',
  );
  if (coords.length < 2) return null;
  try {
    const response: RequestUrlResponse = await withDeadline(
      requestUrl({
        url: buildRouteUrl({ waypoints: coords, mode: route.mode }),
        method: 'GET',
        headers: geoHeaders(),
        throw: false,
      }),
      ROUTE_DEADLINE_MS,
    );
    if (response.status >= 400) return null;
    const payload = response.json as { routes?: { geometry?: { coordinates?: unknown } }[] } | null;
    const line = payload?.routes?.[0]?.geometry?.coordinates;
    if (!Array.isArray(line) || line.length < 2) return null;
    const pairs = line.filter(
      (pair): pair is [number, number] =>
        Array.isArray(pair) && typeof pair[0] === 'number' && typeof pair[1] === 'number',
    );
    return pairs.map(([lng, lat]) => [lat, lng] as const);
  } catch {
    return null;
  }
}