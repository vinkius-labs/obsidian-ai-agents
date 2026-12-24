import { WORDMARK_B64 } from './brand-wordmark';

export const BRAND_ICON_NAME = 'vinkius-mark';

/** The wordmark bytes ride inside the bundle: the official directory
 *  installer downloads only main.js, manifest.json and styles.css, so a
 *  vault read would leave directory installs without the mark. The bytes
 *  decode once per app run, and every draw reuses the same object URL. */
let logoUrl: string | null = null;

/** The wordmark object URL: the bytes decode once, every draw reuses it. */
export function getBrandLogoUrl(): Promise<string> {
  if (logoUrl !== null) return Promise.resolve(logoUrl);
  const bin = atob(WORDMARK_B64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  logoUrl = URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
  return Promise.resolve(logoUrl);
}

/** The wordmark URL once it has landed: null while it loads. */
export function getBrandLogoUrlCached(): string | null {
  return logoUrl;
}

/**
 * The V mark as a UI glyph: the V body and the floating triangle, both filled
 * with `currentColor`. Obsidian paints the icon with the theme's icon color,
 * and the trace surfaces recolor it through `color` (brand orange on the live
 * orbit, success green on a completed step).
 *
 * The geometry comes from the brand assets, scaled from their 380-unit canvas
 * into the 100-unit viewBox Obsidian gives registered icons. The metallic art
 * stays out of the icon registry: at 16px its dark chrome band and hairline
 * highlights collapse into a dark smudge, while the flat silhouette keeps the
 * contrast native icons have.
 */
export const BRAND_ICON_CONTENT =
  '<g transform="scale(0.2631578947368421)">' +
  '<path d="M26.5 35.5 L95 35.5 L190.8 261.5 L292 35.5 L358.5 35.5 L219.5 348.5 L162 348.5 Z" fill="currentColor"/>' +
  '<path d="M141.8 35.5 L238.5 35.5 L190.2 144.5 Z" fill="currentColor"/>' +
  '</g>';

/** The mark as a DOM node at 16px: the flat brand glyph in the 100-unit box
 *  `addIcon` hosts. Built through DOMParser and imported node-for-node, the
 *  same trusted-markup path the lucide helpers use, so no string ever reaches
 *  a host through innerHTML. */
export function brandMarkSvg(): SVGElement {
  const markup =
    '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 100 100" aria-hidden="true">' +
    BRAND_ICON_CONTENT +
    '</svg>';
  const parsed = new DOMParser().parseFromString(markup, 'image/svg+xml');
  return document.importNode(parsed.documentElement, true) as unknown as SVGElement;
}

/** The library glyph for the knowledge panel tab: the lucide `book-open` in the
 *  same 100-unit box the brand icon uses (scale 100/24), stroked so the fill
 *  cartouche reads as an outline, not a smudge. */
export const BOOK_ICON_NAME = 'vinkius-library';

export const BOOK_ICON_CONTENT =
  '<g transform="scale(4.1666666667)" fill="none" stroke="currentColor" stroke-width="0.4" stroke-linecap="round" stroke-linejoin="round">' +
  '<path d="M12 5v16"/>' +
  '<path d="M20.001 19A2 2 0 0 0 22 17V5a2 2 0 0 0-1.999-2L16 3.002A5 5 0 0 0 12 5a5 5 0 0 0-4-2H4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2H8a5 5 0 0 1 4 2 5 5 0 0 1 4-2z"/>' +
  '</g>';
