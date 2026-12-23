/**
 * THE MAP ENGINE HANDLE: Leaflet loads lazily and only where a DOM exists.
 * Leaflet reads `window.requestAnimationFrame` at module load (leaflet-src.js
 * L230), so importing it in a DOM-less context (a test bundle, a server pass)
 * would throw and take the whole plugin down with it. One guard, one seam: a
 * renderer without a window gets null and draws its list fallback, never a
 * crash. The real Obsidian renderer always has a window, so the map draws.
 */

/** The Leaflet namespace the map reads (types come from @types/leaflet). */
export type LeafletNamespace = typeof import('leaflet');

/**
 * Leaflet, or null when the host has no DOM to draw into. The dynamic import
 * stays inside the guard: esbuild evaluates the library only when this call
 * runs, so a DOM-less process never touches its top level. The leaflet
 * package is CommonJS, so the namespace arrives under `default`.
 */
export async function loadLeaflet(): Promise<LeafletNamespace | null> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  try {
    const mod = await import('leaflet');
    const leaflet = ((mod as { default?: unknown }).default ?? mod) as LeafletNamespace;
    return typeof leaflet?.map === 'function' ? leaflet : null;
  } catch {
    return null;
  }
}