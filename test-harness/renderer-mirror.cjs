/* The Electron renderer IS the global: window names globalThis. Product code
 * rides window.setTimeout / window.clearTimeout / window.requestAnimationFrame
 * for popout-window compatibility, and those names resolve the same in Node's
 * globals. The faithful test environment is therefore window === globalThis, so
 * window.setTimeout lands on the real timer. Runners that build a DOM call
 * dom-shim's install() (the same mirror); logic-only runners require this file
 * before they load a bundle. */
'use strict';

if (typeof globalThis.window === 'undefined') {
  globalThis.window = globalThis;
}

/* The browser global IS an EventTarget: window.addEventListener('resize', …).
 * Node's global is not, so the mirror gives the surface the renderer carries,
 * leaving an implementation alone when one exists. */
if (typeof globalThis.addEventListener !== 'function') globalThis.addEventListener = () => {};
if (typeof globalThis.removeEventListener !== 'function') globalThis.removeEventListener = () => {};

module.exports = {};