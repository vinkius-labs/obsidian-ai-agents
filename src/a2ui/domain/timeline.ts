/**
 * THE TIMELINE RENDERER: a DOM port of the timeline primitive — events in
 * order, each with its time, label, detail and icon (an icon name reads as
 * text: the plugin ships no icon set).
 */

import type { TimelineBlock } from '../canonical/timeline';

export function drawTimeline(host: HTMLElement, block: TimelineBlock): void {
  const list = host.createEl('ol', { cls: 'a2ui-timeline' });
  for (const event of block.events) {
    const item = list.createEl('li', { cls: 'a2ui-timeline-item' });
    const row = item.createDiv('a2ui-timeline-row');
    if (event.time !== undefined) row.createSpan({ text: event.time, cls: 'a2ui-timeline-time' });
    row.createSpan({
      text: `${event.icon !== undefined && event.icon.trim() !== '' ? `${event.icon} ` : ''}${event.label}`,
      cls: 'a2ui-timeline-label',
    });
    if (event.detail !== undefined) item.createDiv({ text: event.detail, cls: 'a2ui-timeline-detail' });
  }
}