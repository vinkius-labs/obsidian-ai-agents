/**
 * THE DOMAIN CONTRACT: the interaction surface every domain renderer reads
 * from. Mirrors the Vinkius web app
 * (DomainInteraction) adapted to the plugin's DOM world: one host-provided
 * context instead of React props and hooks.
 */

import type { MapRoute } from '../canonical/map';

/** A resolved place: the coordinates a place name reads to. */
export interface MapPoint {
  lat: number;
  lng: number;
}

/**
 * The map's two host lookups, offered through the context so the map stays a
 * pure renderer: a name to coordinates, and a route to its street geometry
 * ([lat, lng] pairs). Both resolve to null on any failure — the map then simply
 * leaves that place out (the no-network, no-DOM contract).
 */
export interface GeoServices {
  /** A place name to coordinates (Nominatim); null when it resolves to none. */
  resolvePlace(query: string): Promise<MapPoint | null>;
  /** A route's street geometry as [lat, lng] pairs; null when it is unroutable. */
  routeGeometry(route: MapRoute): Promise<readonly (readonly [number, number])[] | null>;
}

/** What a domain renderer may do on the host: ask, open, select. */
export interface DomainContext {
  /** Sends the follow-up text to the agent (the chat's next user message). */
  ask(text: string): void;
  /** Opens an http(s) URL outside the note. */
  open(url: string): void;
  /** Writes the bound selection ('' clears it); the host persists it in the data model. */
  select: ((value: string) => void) | null;
  /** The bound selection's current value ('' when nothing is selected). */
  readonly selected: string;
  /** The follow-up template a clicked point answers ("" when the component declares none). */
  readonly pointPrompt: string;
  /** The map's name-to-place and route lookups; absent when the host ships none. */
  readonly geo?: GeoServices;
  /** Registers a teardown the host runs when this surface disposes (a re-draw
   * over the same host); a stateful renderer frees its native handle here. */
  readonly onDispose?: (dispose: () => void) => void;
}