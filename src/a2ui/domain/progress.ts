/**
 * THE PROGRESS RENDERER: a DOM port of the progress primitive — one rail per
 * item, colored by its tone, with its value text when it carries one.
 */

import type { ProgressBlock } from '../canonical/progress';

export function drawProgress(host: HTMLElement, block: ProgressBlock): void {
  const list = host.createDiv('a2ui-progress-list');
  for (const item of block.items) {
    const row = list.createDiv(`a2ui-progress-row is-${item.tone ?? 'default'}`);
    if (item.label !== '') row.createDiv({ text: item.label, cls: 'a2ui-progress-label' });
    const rail = row.createDiv('a2ui-progress-rail');
    rail.createDiv('a2ui-progress-fill').style.width = `${Math.min(100, Math.max(0, item.percent))}%`;
    if (item.valueText !== undefined) row.createDiv({ text: item.valueText, cls: 'a2ui-progress-value' });
  }
}