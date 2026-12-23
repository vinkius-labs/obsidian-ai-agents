/* The render bundle's entry: the renderer, the binder and the surface
 * assembly, so a smoke can drive the whole path (messages → host). */
export { renderA2ui, SurfaceRenderer, type SurfaceActions } from '../src/a2ui/render';
export { buildSurface, SurfaceBinder, type SurfaceDocument } from '../src/a2ui/model';
export { setRequestFixture } from 'obsidian';