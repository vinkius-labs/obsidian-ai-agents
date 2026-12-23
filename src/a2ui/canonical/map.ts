/** Ported from the Vinkius web app (logic identical). */

import { asArray, isPlainObject, num, str, text } from './helpers';

interface MapPoint {
  lat?: number;
  lng?: number;
  query?: string;
}

export interface MapMarker extends MapPoint {
  label?: string;
  detail?: string;
}

export type MapRouteMode = 'driving' | 'walking' | 'cycling';

export interface MapRoute {
  waypoints: MapPoint[];
  mode: MapRouteMode;
  label?: string;
}

interface MapCircle {
  kind: 'circle';
  center: MapPoint;
  radiusKm: number;
  label?: string;
}

interface MapPolygon {
  kind: 'polygon';
  points: { lat: number; lng: number }[];
  label?: string;
}

type MapShape = MapCircle | MapPolygon;

export interface MapBlock {
  type: 'map';
  markers: MapMarker[];
  routes: MapRoute[];
  shapes: MapShape[];
  center?: { lat: number; lng: number };
  zoom?: number;
}

function isMappablePoint(point: MapPoint): boolean {
  return (point.lat !== undefined && point.lng !== undefined)
    || (typeof point.query === 'string' && point.query.trim().length > 0);
}

function coercePoint(raw: unknown): { lat: number; lng: number } | null {
  if (!isPlainObject(raw)) return null;
  const lat = num(raw, 'lat', 'latitude', 'y');
  const lng = num(raw, 'lng', 'lon', 'longitude', 'x');
  if (lat === undefined || lng === undefined) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return { lat, lng };
}

function coerceLoosePoint(raw: unknown): MapPoint | null {
  if (!isPlainObject(raw)) return null;
  const point = coercePoint(raw);
  if (point) return point;
  const query = text(raw.query ?? raw.place ?? raw.address, 500).trim();
  return query ? { query } : null;
}

function coerceMarker(raw: unknown): MapMarker | null {
  if (!isPlainObject(raw)) return null;
  const point = coerceLoosePoint(raw);
  if (!point) return null;
  const label = str(raw.label ?? raw.title ?? raw.name);
  const detail = text(raw.detail ?? raw.description ?? raw.popup, 600);
  return { ...point, ...(label ? { label } : {}), ...(detail ? { detail } : {}) };
}

const ROUTE_MODES: MapRouteMode[] = ['driving', 'walking', 'cycling'];

function coerceRoute(raw: unknown): MapRoute | null {
  if (!isPlainObject(raw)) return null;
  const waypoints = asArray(raw.waypoints ?? raw.points ?? raw.stops)
    .map(coerceLoosePoint)
    .filter((p): p is MapPoint => p !== null && isMappablePoint(p))
    .slice(0, 25);
  if (waypoints.length < 2) return null;
  const rawMode = str(raw.mode ?? raw.profile ?? raw.travelMode).toLowerCase();
  const mode = ROUTE_MODES.includes(rawMode as MapRouteMode) ? (rawMode as MapRouteMode) : 'driving';
  const label = str(raw.label ?? raw.title ?? raw.name);
  return { waypoints, mode, ...(label ? { label } : {}) };
}

function coerceShape(raw: unknown): MapShape | null {
  if (!isPlainObject(raw)) return null;
  const kind = str(raw.kind ?? raw.type).toLowerCase();
  const label = str(raw.label ?? raw.title ?? raw.name);
  if (kind === 'circle') {
    const center = coerceLoosePoint(raw.center ?? raw);
    const radiusKm = num(raw, 'radiusKm', 'radius_km', 'radiusInKm');
    if (!center || !isMappablePoint(center) || radiusKm === undefined || radiusKm <= 0) return null;
    return { kind: 'circle', center, radiusKm: Math.min(radiusKm, 20_000), ...(label ? { label } : {}) };
  }
  if (kind === 'polygon' || kind === 'area') {
    const points = asArray(raw.points ?? raw.coordinates ?? raw.path)
      .map(coercePoint)
      .filter((p): p is { lat: number; lng: number } => p !== null)
      .slice(0, 500);
    if (points.length < 3) return null;
    return { kind: 'polygon', points, ...(label ? { label } : {}) };
  }
  return null;
}

export function canonicalMapBlock(record: Record<string, unknown>): MapBlock | null {
  const markers = asArray(record.markers ?? record.points ?? record.locations)
    .map(coerceMarker)
    .filter((m): m is MapMarker => m !== null)
    .slice(0, 200);
  const routes = asArray(record.routes ?? record.paths)
    .map(coerceRoute)
    .filter((r): r is MapRoute => r !== null)
    .slice(0, 25);
  const shapes = asArray(record.shapes ?? record.areas)
    .map(coerceShape)
    .filter((s): s is MapShape => s !== null)
    .slice(0, 50);
  if (markers.length === 0 && routes.length === 0 && shapes.length === 0) return null;
  const centerRaw = record.center;
  const center = isPlainObject(centerRaw) ? coercePoint(centerRaw) ?? undefined : undefined;
  const zoom = num(record, 'zoom');
  return {
    type: 'map',
    markers,
    routes,
    shapes,
    ...(center ? { center } : {}),
    ...(zoom !== undefined ? { zoom: Math.max(1, Math.min(19, zoom)) } : {}),
  };
}