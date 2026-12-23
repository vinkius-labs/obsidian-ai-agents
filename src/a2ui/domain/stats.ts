/**
 * THE STATS RENDERER: a DOM port of the stats primitive. Mirrors
 * the Vinkius web app: a card per
 * label, value, hint, trend and icon. The plugin ships no icon set, so an
 * icon name reads as text beside the value.
 */

import type { StatsBlock } from '../canonical/stats';

export function drawStats(host: HTMLElement, block: StatsBlock): void {
  const grid = host.createDiv('a2ui-stats');
  for (const stat of block.stats) {
    const cell = grid.createDiv('a2ui-stat-card');
    cell.createDiv({ text: stat.label, cls: 'a2ui-stat-label' });
    const value = cell.createDiv({ text: stat.value, cls: 'a2ui-stat-value' });
    if (stat.trend !== undefined) {
      const glyph = stat.trend === 'up' ? '▲' : stat.trend === 'down' ? '▼' : '—';
      value.createSpan({ text: ` ${glyph}`, cls: `a2ui-trend is-${stat.trend}` });
    }
    if (stat.icon !== undefined && stat.icon.trim() !== '') {
      value.createSpan({ text: ` ${stat.icon}`, cls: 'a2ui-stat-icon' });
    }
    if (stat.hint !== undefined) cell.createDiv({ text: stat.hint, cls: 'a2ui-stat-hint' });
  }
}