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

export function openExternal(url: string): void {
  if (!isSafeUrl(url)) return;
  try {
    const { shell } = require('electron') as { shell: { openExternal(target: string): Promise<void> } };
    void shell.openExternal(url);
  } catch {
    window.open(url, '_blank', 'noopener,noreferrer');
  }
}