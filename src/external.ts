import { LINK_SCHEME } from './a2ui/model';

/** The same URL law the surface draws by (model.ts LINK_SCHEME): http(s),
 * mailto, tel, parseable. One law, two gates — the anchors and the host. */
function isSafeUrl(url: string): boolean {
  try {
    new URL(url);
  } catch {
    return false;
  }
  return LINK_SCHEME.test(url);
}

/** The host route for external links: the renderer calls window.open and the
 *  app main process routes the URL to the system browser (its
 *  setWindowOpenHandler ends in shell.openExternal; the app itself draws this
 *  same route for external link clicks). No Electron require crosses the
 *  bundle. */
export function openExternal(url: string): void {
  if (!isSafeUrl(url)) return;
  window.open(url, '_blank', 'noopener,noreferrer');
}