/**
 * THE KEY-VALUE RENDERER: a DOM port of the key-value primitive — the details
 * grid a dealt record reads as. Mirrors
 * the Vinkius web app: short
 * values sit on the right of their key; when any value is a sentence the whole
 * list stacks each value under its key, so prose never wraps into a narrow
 * column. The layout is declared on the grid (`data-layout`), and
 * a2ui-core.css draws the rows.
 */

import type { KeyValueBlock } from '../canonical/key-value';

/** A value past this many characters reads as a sentence, not a datum
 * (mirrors key-value-renderer.tsx SENTENCE_LENGTH). */
const SENTENCE_LENGTH = 36;

/** Markdown decoration removed, so the stacked read never carries it
 * (mirrors plainValue). */
function plainValue(value: string): string {
  return value.replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/[*_`]/g, '').trim();
}

export function drawKeyValue(host: HTMLElement, block: KeyValueBlock): void {
  const stacked = block.entries.some((entry) => plainValue(entry.value).length > SENTENCE_LENGTH);
  const grid = host.createDiv('a2ui-keyvalue');
  grid.setAttribute('data-layout', stacked ? 'stacked' : 'inline');
  for (const entry of block.entries) {
    const row = grid.createDiv('a2ui-keyvalue-row');
    row.createDiv({ text: entry.key, cls: 'a2ui-keyvalue-key' });
    row.createDiv({ text: entry.value, cls: 'a2ui-keyvalue-value' });
  }
}