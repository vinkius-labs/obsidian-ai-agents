/**
 * THE MAP RENDERER: a Leaflet map, the same engine the cloud draws with
 * (the Vinkius web app) — OSM tiles,
 * divIcon pins with popups, radius circles and area polygons, routes resolved
 * through OSRM, bounding the points it holds. A place that arrives as a name is
 * geocoded through the host's lookup (Nominatim, one a second); a route's stops
 * resolve to street geometry, a straight dash standing in until it does. Where
 * the host has no DOM (a test bundle, a server pass), Leaflet cannot load, so the
 * map reads as its declared geography — the same list the model named, each item
 * a link to the place it claims.
 */

import type {
  LatLngBounds as LeafletBounds,
  LatLngExpression,
  LatLngTuple,
  Map as LeafletMap,
  Polyline as LeafletPolyline,
} from 'leaflet';
import type { MapBlock, MapMarker, MapRoute } from '../canonical/map';
import type { DomainContext } from './types';
import { loadLeaflet, type LeafletNamespace } from './leaflet';
import { openInMapsHref, popupHtml } from './map-geometry';
import { lucide } from '../../views/icons';

const OSM_TILES = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';
const OSM_ATTRIBUTION = '&copy; OpenStreetMap contributors';
/** The detach guard's cadence: half a second ends a map whose element left the
 * document without waiting a minute to do it. */
const DETACH_CHECK_MS = 500;
/** The grace a map born in a detached host gets before it dies: the chat
 * builds every message element detached and appends it after the render, so
 * the host connects within a render cycle. One minute for the rest. */
const ATTACH_GRACE_MS = 60_000;
/** The divIcon the pins ride: an 18px anchor over a 12px brand dot
 * (map-renderer.tsx L11-16, a2ui-map.css draws the dot). */
const PIN_ICON_SIZE: [number, number] = [18, 18];
const PIN_ICON_ANCHOR: [number, number] = [9, 9];
const PIN_ICON_CLASS = 'a2ui-map-pin-wrap';
const PIN_ICON_HTML = '<span class="a2ui-map-pin"></span>';

export function drawMap(host: HTMLElement, block: MapBlock, ctx: DomainContext): void {
  void loadLeaflet().then((leaflet) => {
    if (leaflet === null) {
      drawMapList(host, block, ctx);
      return;
    }
    mountMap(host, block, ctx, leaflet);
  });
}

/**
 * The live map: tiles first, then markers, shapes and routes, then the frame the
 * points fill. Name lookups and route geometry settle asynchronously into a map
 * that is already drawn; a re-draw over this host disposes the map (the surface
 * runs the teardown the renderer registered), so tiles stop and listeners drop.
 */
function mountMap(host: HTMLElement, block: MapBlock, ctx: DomainContext, L: LeafletNamespace): void {
  const frame = host.createDiv('a2ui-map-frame');
  const element = frame.createDiv('a2ui-map');
  // The constructor view is a load trigger, not the framing: Map.initialize only
  // calls setView (and fires 'load') when the options carry a center and a
  // zoom. Without one, every addLayer queues behind whenReady and any layer
  // reading _map (a circle's getBounds) throws before the layers attach — the
  // evidence of 2026-12-22. The framing law below re-frames once the points
  // are known.
  const map = L.map(element, {
    attributionControl: true,
    scrollWheelZoom: false,
    center: [block.center?.lat ?? 0, block.center?.lng ?? 0],
    zoom: block.zoom ?? (block.center === undefined ? 2 : 12),
  });
  L.tileLayer(OSM_TILES, { maxZoom: 19, attribution: OSM_ATTRIBUTION }).addTo(map);

  // The map lives until its renderer disposes it: it stops fetching tiles and
  // drops its listeners then. The detach guard watches the element's presence
  // in the document on a timer, never on a single frame: the chat builds every
  // message element detached and appends it after the render that draws the
  // map, so a one-frame check kills every map born there (the evidence of
  // 2026-12-22). Attached, the guard ends the map when the element leaves the
  // document; a host that never attaches dies at the grace; one still
  // assembling waits.
  let alive = true;
  // The host is built DETACHED (buildMessageElement renders into an <article>
  // outside the document, then appends it): Leaflet reads the container size as
  // 0 and the tile pane collapses for the whole life of the map. Leaflet never
  // re-measures the container — trackResize listens to window resize only
  // (leaflet-src.js L4431-4432) — so the map watches its own box and invalidates
  // the size the moment it gains layout. The observer fires once on observe
  // (0x0 while detached) and again once the element sits in the document with
  // real dimensions, which is exactly when the map must re-fit; a resize (the
  // panel opening, the height toggling) re-fits it too.
  const resizeObserver = typeof ResizeObserver === 'undefined'
    ? null
    : new ResizeObserver(() => { if (alive) map.invalidateSize(); });
  resizeObserver?.observe(element);
  ctx.onDispose?.(() => { alive = false; resizeObserver?.disconnect(); map.remove(); });
  const startedAtMs = Date.now();
  let connected = false;
  const watchDetach = (): void => {
    if (!alive) return; // the renderer's cleanup already removed the map
    if (element.isConnected) connected = true;
    else if (connected || Date.now() - startedAtMs >= ATTACH_GRACE_MS) {
      alive = false;
      map.remove();
      return;
    }
    window.setTimeout(watchDetach, DETACH_CHECK_MS);
  };
  window.setTimeout(watchDetach, DETACH_CHECK_MS);

  const points: LatLngExpression[] = [];
  const pin = (lat: number, lng: number, label?: string, detail?: string): void => {
    const marker = L.marker([lat, lng], { icon: L.divIcon({ className: PIN_ICON_CLASS, html: PIN_ICON_HTML, iconSize: PIN_ICON_SIZE, iconAnchor: PIN_ICON_ANCHOR }) });
    if (label !== undefined || detail !== undefined) marker.bindPopup(popupHtml(label, detail));
    marker.addTo(map);
    points.push([lat, lng]);
  };

  // Markers: coordinates place a pin now; a name queues a lookup (below) into
  // the same pin.
  const pending: { query: string; label?: string; detail?: string }[] = [];
  for (const marker of block.markers) {
    placePoint(marker, pin, pending);
  }

  // Shapes: a radius circle or an area polygon, banded into the points they
  // hold. A circle centred on a name queues its lookup too.
  for (const shape of block.shapes) {
    if (shape.kind === 'circle') {
      const center = shape.center;
      if (center.lat === undefined || center.lng === undefined) {
        pending.push({ query: center.query ?? '', label: shape.label });
        continue;
      }
      const circle = L.circle([center.lat, center.lng], { radius: shape.radiusKm * 1000, className: 'a2ui-map-shape' });
      if (shape.label !== undefined) circle.bindPopup(popupHtml(shape.label));
      circle.addTo(map);
      const bounds = circle.getBounds();
      points.push(bounds.getNorthEast(), bounds.getSouthWest());
    } else {
      const ring = shape.points.map((point): LatLngExpression => [point.lat, point.lng]);
      const polygon = L.polygon(ring, { className: 'a2ui-map-shape' });
      if (shape.label !== undefined) polygon.bindPopup(popupHtml(shape.label));
      polygon.addTo(map);
      points.push(...ring);
    }
  }

  // Routes: endpoints pin, a straight dash stands in for the drive, and OSRM's
  // street geometry replaces it when it settles (alive-guarded, so a disposed
  // map never draws into the void).
  for (const route of block.routes) {
    const resolved = route.waypoints.filter(
      (stop): stop is { lat: number; lng: number } => stop.lat !== undefined && stop.lng !== undefined,
    );
    const named = route.waypoints.filter((stop) => stop.lat === undefined || stop.lng === undefined);
    if (resolved.length >= 2) {
      resolved.forEach((stop, index) => { if (index === 0 || index === resolved.length - 1) pin(stop.lat, stop.lng); });
      const placeholder = L.polyline(resolved, { className: 'a2ui-map-route a2ui-map-route-fallback', dashArray: '6 8' });
      if (route.label !== undefined) placeholder.bindPopup(popupHtml(route.label));
      placeholder.addTo(map);
      resolveRouteGeometry(map, L, ctx, route, placeholder, () => alive);
    }
    if (named.length > 0) {
      // A route with named stops: resolve them, then the same placeholder-and-
      // geometry pass runs over the complete stop list.
      void Promise.all(named.map((stop) => ctx.geo?.resolvePlace(stop.query ?? '') ?? Promise.resolve(null))).then((stops) => {
        if (!alive) return;
        const full = [...resolved, ...stops.filter((s): s is { lat: number; lng: number } => s !== null)];
        if (full.length < 2) return;
        full.forEach((stop, index) => { if (index === 0 || index === full.length - 1) pin(stop.lat, stop.lng); });
        const placeholder = L.polyline(full, { className: 'a2ui-map-route a2ui-map-route-fallback', dashArray: '6 8' });
        if (route.label !== undefined) placeholder.bindPopup(popupHtml(route.label));
        placeholder.addTo(map);
        resolveRouteGeometry(map, L, ctx, route, placeholder, () => alive);
      });
    }
  }

  // Name lookups (markers and circle centres): one a second, into pins as they
  // land, then the frame re-fit around whatever the points became.
  if (pending.length > 0) {
    void Promise.all(pending.map((entry) => ctx.geo?.resolvePlace(entry.query) ?? Promise.resolve(null))).then((resolved) => {
      if (!alive) return;
      resolved.forEach((point, index) => {
        if (point === null) return;
        pin(point.lat, point.lng, pending[index]?.label, pending[index]?.detail);
      });
      if (block.center === undefined && points.length > 0) refit(map, L, block, points);
    });
  }

  // Framing (map-renderer.tsx L255-265): a declared centre wins, a single point
  // centres, several bound, nothing left looks at the world.
  const first = points[0];
  if (block.center !== undefined) map.setView([block.center.lat, block.center.lng], block.zoom ?? 12);
  else if (points.length === 1 && first !== undefined) map.setView(first, block.zoom ?? 12);
  else if (points.length > 1) map.fitBounds(boundsOf(L, points));
  else if (pending.length > 0) map.setView([20, 0], 2);
  else map.setView([0, 0], block.zoom ?? 2);

  mountControls(frame, map, block, ctx);
}

/** A marker placement: coordinates drop a pin, a name queues a lookup. */
function placePoint(
  marker: MapMarker,
  pin: (lat: number, lng: number, label?: string, detail?: string) => void,
  pending: { query: string; label?: string; detail?: string }[],
): void {
  if (marker.lat !== undefined && marker.lng !== undefined) pin(marker.lat, marker.lng, marker.label, marker.detail);
  else pending.push({ query: marker.query ?? '', label: marker.label, detail: marker.detail });
}

/** Resolves a route's street geometry and swaps it in for the dash, only while
 * the map lives (a disposed map is never drawn into). */
function resolveRouteGeometry(
  map: LeafletMap,
  L: LeafletNamespace,
  ctx: DomainContext,
  route: MapRoute,
  placeholder: LeafletPolyline,
  isAlive: () => boolean,
): void {
  void (ctx.geo?.routeGeometry(route) ?? Promise.resolve(null)).then((geometry) => {
    if (!isAlive() || geometry === null) return;
    placeholder.remove();
    const path: LatLngExpression[] = geometry.map((pair): LatLngTuple => [pair[0], pair[1]]);
    const line = L.polyline(path, { className: 'a2ui-map-route' });
    if (route.label !== undefined) line.bindPopup(popupHtml(route.label));
    line.addTo(map);
  });
}

/** The bounding box around the points, padded so the frame breathes
 * (map-renderer.tsx L251 `L.latLngBounds(points).pad(0.15)`). */
function boundsOf(L: LeafletNamespace, points: LatLngExpression[]): LeafletBounds {
  return L.latLngBounds(points).pad(0.15);
}

/** Re-fits the frame after late points land (a lookup resolving): single point
 * centres, several bound (map-renderer.tsx L249-252). */
function refit(map: LeafletMap, L: LeafletNamespace, block: MapBlock, points: LatLngExpression[]): void {
  if (block.center !== undefined) return;
  const first = points[0];
  if (points.length === 1 && first !== undefined) map.setView(first, block.zoom ?? 12);
  else if (points.length > 1) map.fitBounds(boundsOf(L, points));
}

/** The map's own overlay controls: open the place in the user's maps app, and
 * expand the frame (the in-place stand-in for the cloud's portal dialog). */
function mountControls(frame: HTMLElement, map: LeafletMap, block: MapBlock, ctx: DomainContext): void {
  const actions = frame.createDiv('a2ui-map-actions');
  const href = openInMapsHref(block);
  if (href !== null) {
    const open = actions.createEl('button', { cls: 'a2ui-map-action', attr: { type: 'button', title: 'Open in maps', 'aria-label': 'Open in maps' } });
    open.replaceChildren(lucide('navigation', 16, 1.8));
    open.addEventListener('click', () => { ctx.open(href); });
  }
  const expandButton = actions.createEl('button', { cls: 'a2ui-map-action', attr: { type: 'button', title: 'Expand map', 'aria-label': 'Expand map' } });
  expandButton.replaceChildren(lucide('expand', 16, 1.8));
  let expanded = false;
  expandButton.addEventListener('click', () => {
    expanded = !expanded;
    frame.classList.toggle('is-expanded', expanded);
    expandButton.setAttribute('aria-label', expanded ? 'Collapse map' : 'Expand map');
    expandButton.setAttribute('title', expanded ? 'Collapse map' : 'Expand map');
    expandButton.replaceChildren(lucide(expanded ? 'collapse' : 'expand', 16, 1.8));
    if (expanded) map.scrollWheelZoom.enable();
    else map.scrollWheelZoom.disable();
    window.requestAnimationFrame(() => { map.invalidateSize(); });
  });
}

/**
 * The declared geography, read where Leaflet cannot draw (no DOM): each place a
 * link to the coordinates or search it names, each route its stops, each shape
 * its kind. The model's claim, never a fabricated coordinate.
 */
function drawMapList(host: HTMLElement, block: MapBlock, ctx: DomainContext): void {
  const panel = host.createDiv('a2ui-map-fallback');
  const stacks = panel.createDiv('a2ui-map-stacks');

  if (block.markers.length > 0) {
    const section = stacks.createDiv('a2ui-map-section');
    section.createSpan({ text: `Places (${block.markers.length})`, cls: 'a2ui-map-section-label' });
    const list = section.createEl('ul', { cls: 'a2ui-map-markers' });
    for (const marker of block.markers) {
      const item = list.createEl('li', { cls: 'a2ui-map-marker' });
      const link = item.createEl('a', { cls: 'a2ui-map-marker-link' });
      link.setText(marker.label ?? marker.query ?? 'Place');
      const target = marker.lat !== undefined && marker.lng !== undefined
        ? osmLink(marker.lat, marker.lng, block.zoom)
        : marker.query !== undefined ? searchLink(marker.query, block.zoom) : null;
      if (target !== null) {
        link.addEventListener('click', (event) => {
          event.preventDefault();
          ctx.open(target);
        });
      } else {
        link.addClass('is-plain');
      }
      if (marker.detail !== undefined) item.createDiv({ text: marker.detail, cls: 'a2ui-map-marker-detail' });
    }
  }

  if (block.routes.length > 0) {
    const section = stacks.createDiv('a2ui-map-section');
    section.createSpan({ text: `Routes (${block.routes.length})`, cls: 'a2ui-map-section-label' });
    const list = section.createEl('ul', { cls: 'a2ui-map-routes' });
    for (const route of block.routes) {
      const item = list.createEl('li', { cls: 'a2ui-map-route' });
      item.createSpan({ text: route.label ?? route.mode, cls: 'a2ui-map-route-label' });
      const stops = route.waypoints
        .map((waypoint) => waypoint.query ?? (waypoint.lat !== undefined && waypoint.lng !== undefined ? `${waypoint.lat}, ${waypoint.lng}` : null))
        .filter((stop): stop is string => stop !== null);
      item.createDiv({ text: stops.join(' → '), cls: 'a2ui-map-route-stops' });
    }
  }

  if (block.shapes.length > 0) {
    const section = stacks.createDiv('a2ui-map-section');
    section.createSpan({ text: `Shapes (${block.shapes.length})`, cls: 'a2ui-map-section-label' });
    const list = section.createEl('ul', { cls: 'a2ui-map-shapes' });
    for (const shape of block.shapes) {
      const item = list.createEl('li', { cls: 'a2ui-map-shape' });
      item.createSpan({ text: shape.label ?? (shape.kind === 'circle' ? `Circle ${shape.radiusKm} km` : `Polygon (${shape.points.length} points)`), cls: 'a2ui-map-shape-label' });
    }
  }
}

function osmLink(lat: number, lng: number, zoom: number | undefined): string {
  const mapZoom = zoom !== undefined ? `&zoom=${zoom}` : '';
  return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=15${mapZoom}`;
}

function searchLink(query: string, zoom: number | undefined): string {
  const mapZoom = zoom !== undefined ? `&zoom=${zoom}` : '';
  return `https://www.openstreetmap.org/search?query=${encodeURIComponent(query)}${mapZoom}`;
}