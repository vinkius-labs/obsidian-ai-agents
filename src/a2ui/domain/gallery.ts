/**
 * THE GALLERY RENDERER: a DOM port of the gallery primitive — images in a
 * mosaic row or grid, each with its credit, opening outside the note. The
 * cloud fetches a query's images from an image service at render time; the
 * plugin ships no image service, so the delivered images are the gallery, and
 * a query with no delivered images renders nothing (the cloud's law: photos
 * illustrate, they never leave an "unavailable" frame).
 */

import type { GalleryBlock } from '../canonical/gallery';
import type { DomainContext } from './types';

export function drawGallery(host: HTMLElement, block: GalleryBlock, ctx: DomainContext): void {
  if (block.images.length === 0) return;
  const grid = host.createDiv(`a2ui-gallery a2ui-gallery-${block.layout}`);
  for (const image of block.images.slice(0, block.limit)) {
    const figure = grid.createDiv('a2ui-gallery-figure');
    const open = figure.createEl('button', {
      cls: 'a2ui-gallery-open',
      attr: { 'aria-label': `Open image${image.alt === undefined ? '' : `: ${image.alt}`}` },
    });
    open.createEl('img', { attr: { src: image.url, alt: image.alt ?? '', loading: 'lazy' } });
    if (image.credit !== undefined) open.createDiv({ text: image.credit, cls: 'a2ui-gallery-credit' });
    const target = image.full ?? image.href ?? image.url;
    open.addEventListener('click', () => ctx.open(target));
  }
}