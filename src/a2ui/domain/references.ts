/**
 * THE REFERENCES RENDERER: a DOM port of the references primitive — the sources
 * a claim stands on, each link opening outside the note.
 */

import type { ReferencesBlock } from '../canonical/references';
import type { DomainContext } from './types';

export function drawReferences(host: HTMLElement, block: ReferencesBlock, ctx: DomainContext): void {
  const list = host.createEl('ul', { cls: 'a2ui-references' });
  for (const item of block.items) {
    const entry = list.createEl('li', { cls: 'a2ui-reference' });
    const title = entry.createSpan({ text: item.title, cls: 'a2ui-reference-title' });
    if (item.url !== undefined) {
      const link = title.createEl('a', { attr: { href: item.url, target: '_blank', rel: 'noopener' } });
      link.addEventListener('click', (event) => {
        event.preventDefault();
        ctx.open(item.url ?? '');
      });
    }
    const meta = entry.createSpan({ cls: 'a2ui-reference-meta' });
    if (item.publisher !== undefined) meta.createSpan({ text: item.publisher });
    if (item.date !== undefined) meta.createSpan({ text: item.date });
    if (item.locator !== undefined) meta.createSpan({ text: item.locator });
  }
}