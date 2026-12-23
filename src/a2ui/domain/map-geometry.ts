/**
 * THE MAP'S PURE GEOMETRY: the URL and string builders a map reads, with no
 * DOM and no network, so the host can test them directly. Ported from
 * the Vinkius web app — openInMapsHref
 * (L78-97), escapeHtml/popupHtml (L30-40) are logic-identical; the geocode and
 * route URL builders mirror geocode.ts (L10) and map-renderer.tsx (L46-48).
 */

import type { MapBlock, MapRoute, MapRouteMode } from '../canonical/map';

/** The public OpenStreetMap geocoder and the OSRM demo router (map-renderer.tsx L23). */
export const NOMINATIM_BASE = 'https://nominatim.openstreetmap.org/search';
export const OSRM_BASE = 'https://router.project-osrm.org/route/v1';

/** The OSRM profile each travel mode rides (map-renderer.tsx L24-28). */
export const OSRM_PROFILE: Readonly<Record<MapRouteMode, string>> = {
  driving: 'driving',
  walking: 'foot',
  cycling: 'bike',
};

/** The travel mode Google Maps reads for a route (map-renderer.tsx L65). */
const MAPS_TRAVEL_MODE: Readonly<Record<MapRouteMode, string>> = {
  driving: 'driving',
  walking: 'walking',
  cycling: 'bicycling',
};

/** A point as a Maps place: its coordinates, or its name when it has none. */
function mapsPlace(point: { lat?: number; lng?: number; query?: string }): string | null {
  if (point.lat !== undefined && point.lng !== undefined) return `${point.lat},${point.lng}`;
  return point.query?.trim() || null;
}

/**
 * The same place or route in the user's maps app (the cross-platform Maps
 * URL scheme: a phone opens its app, a desktop the web map). A route opens as
 * directions with its stops and travel mode; a single place as a search.
 * Several unrelated markers have no single destination, so no link (port of
 * map-renderer.tsx:78-97, logic identical).
 */
export function openInMapsHref(block: MapBlock): string | null {
  const route = block.routes[0];
  if (route !== undefined) {
    const stops = route.waypoints.map(mapsPlace);
    const origin = stops[0];
    const destination = stops[stops.length - 1];
    if (stops.length < 2 || origin === null || origin === undefined) return null;
    if (destination === null || destination === undefined) return null;
    const params = new URLSearchParams({
      api: '1',
      origin,
      destination,
      travelmode: MAPS_TRAVEL_MODE[route.mode] ?? 'driving',
    });
    if (stops.length > 2) params.set('waypoints', stops.slice(1, -1).join('|'));
    return `https://www.google.com/maps/dir/?${params.toString()}`;
  }
  if (block.markers.length === 1) {
    const marker = block.markers[0];
    if (marker === undefined) return null;
    const place = mapsPlace(marker);
    return place !== null ? `https://www.google.com/maps/search/?${new URLSearchParams({ api: '1', query: place }).toString()}` : null;
  }
  return null;
}

/**
 * The Nominatim lookup for a place name (geocode.ts:10, path and params
 * identical): one result, JSON, the query URL-encoded.
 */
export function buildGeocodeUrl(query: string): string {
  return `${NOMINATIM_BASE}?format=json&limit=1&q=${encodeURIComponent(query)}`;
}

/**
 * The OSRM route request for a resolved waypoint list (map-renderer.tsx
 * L46-48): full geometry, GeoJSON, the profile the mode reads. Waypoints carry
 * coordinates only ('lng,lat' pairs); a stop that resolved to a name is not
 * routable and is left to the caller.
 */
export function buildRouteUrl(route: MapRoute): string {
  const coords = route.waypoints.map((waypoint) => `${waypoint.lng},${waypoint.lat}`).join(';');
  const profile = OSRM_PROFILE[route.mode] ?? 'driving';
  return `${OSRM_BASE}/${profile}/${coords}?overview=full&geometries=geojson`;
}

/** The HTML entity escape a popup label needs (map-renderer.tsx L30-34). */
export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch] ?? ch
  ));
}

/** A popup's content: a bold label and, when it carries one, a muted detail
 * (map-renderer.tsx L36-40). Both escaped — a place name is model text. */
export function popupHtml(label?: string, detail?: string): string {
  const title = label !== undefined ? `<strong>${escapeHtml(label)}</strong>` : '';
  const body = detail !== undefined ? `<span>${escapeHtml(detail)}</span>` : '';
  return `<div class="a2ui-map-popup">${title}${body}</div>`;
}