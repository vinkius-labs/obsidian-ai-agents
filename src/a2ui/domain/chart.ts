/**
 * THE CHART RENDERER: the semantic payload drawn as SVG, no chart library.
 *
 * THE CONTRACT IS THE PAYLOAD (the Vinkius web app
 * canonical chart module): the model declares the data and the family, the host composes the
 * visual. SVG covers the plottable families (bar, line, area, horizontalBar,
 * stackedBar, pie, donut, funnel, scatter); the rest (heatmap, radar, sankey,
 * gauge, waterfall, treemap) degrade to the payload as a table, never a broken
 * chart — the same law the cloud applies when a family cannot plot.
 *
 * INTERACTION (mirrors chart-renderer.tsx): a click on a point of a selectable
 * family toggles the bound selection (a second click on the same label clears
 * it, and every other item recedes to the dim opacity); otherwise the point's
 * label/series/value answer the `pointPrompt` template. Every value carries a
 * title tooltip; the head band carries the panel's title and its copy action.
 * No dependencies, no
 * network; the palette lives in a2ui-core.css (`--a2ui-s0` … `--a2ui-s11`).
 */

import type { CanonicalChartPayload } from '../canonical';
import { fillFollowUp } from './follow-up';
import { copyAction, domainToolbar } from './toolbar';
import type { DomainContext } from './types';

const SVG_NS = 'http://www.w3.org/2000/svg';

/** The families whose items carry a label a selection can name (mirrors SELECTABLE_KINDS). */
export const SELECTABLE_KINDS: ReadonlySet<string> = new Set([
  'bar', 'line', 'area', 'horizontalBar', 'stackedBar', 'pie', 'donut', 'funnel', 'waterfall',
]);

/** The opacities: the selected item stays at full strength, the others recede (mirrors DIMMED). */
const DIMMED = 'is-dimmed';

/** The chart's data as a table: what it plots, in the shape of its family. */
export function chartTable(payload: CanonicalChartPayload): { header: string[]; rows: string[][] } {
  const number = (value: number | null | undefined): string => (typeof value === 'number' && Number.isFinite(value) ? String(value) : '');
  if (payload.categories && payload.series) {
    const series = payload.series;
    return {
      header: ['', ...series.map((entry) => entry.name)],
      rows: payload.categories.map((category, index) => [category, ...series.map((entry) => number(entry.values[index]))]),
    };
  }
  if (payload.points) {
    return {
      header: ['label', 'series', 'x', 'y', 'size'],
      rows: payload.points.map((point) => [point.label ?? '', point.series ?? '', number(point.x), number(point.y), number(point.size)]),
    };
  }
  if (payload.cells) return { header: ['x', 'y', 'value'], rows: payload.cells.map((cell) => [cell.x, cell.y, number(cell.value)]) };
  if (payload.links) return { header: ['source', 'target', 'value'], rows: payload.links.map((link) => [link.source, link.target, number(link.value)]) };
  if (payload.data) return { header: ['label', 'value'], rows: payload.data.map((entry) => [entry.label, number(entry.value)]) };
  return { header: ['value'], rows: [[number(payload.value)]] };
}

interface SeriesSpec {
  readonly name: string;
  readonly values: readonly (number | null)[];
}

interface DrawState {
  readonly ctx: DomainContext;
  readonly payload: CanonicalChartPayload;
  readonly selected: string;
  readonly selectable: boolean;
  readonly pointPrompt: string;
  readonly canAsk: boolean;
}

/** The payload read as labels plus series, whichever shape the family delivered. */
function seriesOf(payload: CanonicalChartPayload): { labels: string[]; series: SeriesSpec[] } {
  if (payload.categories && payload.series) {
    return { labels: [...payload.categories], series: [...payload.series] };
  }
  const data = payload.data ?? [];
  return {
    labels: data.map((entry, index) => entry.label === '' ? String(index + 1) : entry.label),
    series: [{ name: '', values: data.map((entry) => entry.value) }],
  };
}

/** Draws one chart. The point prompt, if any, lives in the context. */
export function drawChart(host: HTMLElement, payload: CanonicalChartPayload, ctx: DomainContext): void {
  const selectable = ctx.select !== null && SELECTABLE_KINDS.has(payload.kind);
  const canAsk = !selectable && ctx.pointPrompt !== '';
  const selected = selectable ? ctx.selected : '';
  const state: DrawState = { ctx, payload, selected, selectable, pointPrompt: ctx.pointPrompt, canAsk };
  const panel = host.createDiv('a2ui-chart');
  domainToolbar(panel, {
    title: payload.title,
    actions: (band) => {
      copyAction(band, 'Copy data', () => {
        const table = chartTable(payload);
        return [table.header, ...table.rows];
      });
    },
  });
  const body = panel.createDiv('a2ui-chart-body');

  const families: Record<string, (s: DrawState, panel: HTMLElement) => void> = {
    bar: drawBars(false),
    horizontalBar: drawBars(true),
    stackedBar: drawStackedBars,
    line: drawLines(true),
    area: drawLines(false),
    pie: drawPie(false),
    donut: drawPie(true),
    funnel: drawFunnel,
    scatter: drawScatter,
  };
  const draw = families[payload.kind];
  if (draw !== undefined) draw(state, body);
  else drawAsTable(body, payload);

  if (selected !== '') selectionChip(body, state);
}

/** The click semantics every point shares: selection toggles first, then the point prompt. */
function fire(state: DrawState, label: string, series: string, value: number | null): void {
  if (label === '') return;
  const select = state.selectable ? state.ctx.select : null;
  if (select !== null) {
    select(state.selected === label ? '' : label);
    return;
  }
  if (state.canAsk) {
    state.ctx.ask(fillFollowUp(state.pointPrompt, [
      { names: ['label'], label: 'label', value: label },
      { names: ['series'], label: 'series', value: series },
      { names: ['value'], label: 'value', value: value === null ? '' : String(value) },
    ]));
  }
}

function dim(state: DrawState, label: string): string {
  return state.selectable && state.selected !== '' && state.selected !== label ? ` ${DIMMED}` : '';
}

function valueText(state: DrawState, value: number | null): string {
  return `${value ?? ''}${state.payload.unit ?? ''}`;
}

/** ECharts `axisLabel.interval: 'auto'` — the gold's configs set no manual
 * interval (chart-tokens.ts), so ECharts auto-skips labels that would
 * overlap. The SVG port reproduces the rule deterministically: a tick is
 * kept only when its label, at the 11px axis size, clears the previous
 * kept label by at least a 6px gutter. 11px axisValueFontSize
 * (chart-tokens.ts:8) reads ~6 viewBox units per char. */
const LABEL_UNIT = 6;
const LABEL_GUTTER = 6;

function tickStep(pitch: number, labels: readonly string[]): number {
  if (pitch <= 0) return 1;
  const widest = Math.max(...labels.map((label) => Math.min(label.length, 9) * LABEL_UNIT));
  return Math.max(1, Math.ceil((widest + LABEL_GUTTER) / pitch));
}

function svgEl(name: string, attrs: Record<string, string | number>, parent: Element): SVGElement {
  const el = document.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  parent.appendChild(el);
  return el;
}

function newSvg(host: HTMLElement, height: number, label: string): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 360 ${height}`);
  svg.setAttribute('class', 'a2ui-chart-svg');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', label);
  host.appendChild(svg);
  return svg;
}

function titleFor(el: Element, text: string): void {
  const title = document.createElementNS(SVG_NS, 'title');
  title.textContent = text;
  el.appendChild(title);
}

function seriesClass(index: number): string {
  return `a2ui-series-${index % 12}`;
}


function attach(el: Element, fireClick: () => void): void {
  el.classList.add('is-interactive');
  el.addEventListener('click', fireClick);
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function valueLabel(state: DrawState, label: string, series: string, value: number | null): string {
  const name = series === '' ? '' : ` · ${series}`;
  return `${label === '' ? 'Point' : label}${name}: ${valueText(state, value)}`;
}

/** Vertical bars (grouped per category, one color per series). */
function drawBars(horizontal: boolean) {
  return (state: DrawState, panel: HTMLElement): void => {
    const { labels, series } = seriesOf(state.payload);
    if (labels.length === 0 || series.length === 0) {
      drawAsTable(panel, state.payload);
      return;
    }
    // The domain carries the zero (ECharts law: bars scale across zero and
    // negatives grow the other way). A `1` floor once flattened a negative-only
    // series into 1px stubs (evidence 2026-12-22); the zero line stands where
    // zero is, and the bars grow from it.
    const values = series.flatMap((s) => s.values.filter((v): v is number => v !== null));
    const hi = Math.max(0, ...values);
    const lo = Math.min(0, ...values);
    const span = hi - lo === 0 ? 1 : hi - lo;
    const top = 10;
    const left = 30;
    const bottom = horizontal ? 8 : 32;
    const height = horizontal ? Math.max(120, labels.length * 26 + top + bottom) : 190;
    const svg = newSvg(panel, height, state.payload.title ?? 'Chart');
    const innerW = 360 - left - 6;
    const innerH = height - top - bottom;
    if (hi !== 0) {
      const axis = svgEl('text', { x: left - 4, y: top + 8, class: 'a2ui-chart-axis', 'text-anchor': 'end' }, svg);
      axis.textContent = String(Math.round(hi));
    }
    if (lo < 0) {
      const floor = svgEl('text', {
        x: left - 4, y: (horizontal ? height - 2 : top + innerH + 14), class: 'a2ui-chart-axis', 'text-anchor': 'end',
      }, svg);
      floor.textContent = String(Math.round(lo));
    }
    if (horizontal) {
      // The zero sits at its fraction of the signed range from the left: an
      // all-negative series puts zero at the RIGHT edge, and the bars grow
      // leftward into the canvas (a left-edge zero drew them off-view,
      // evidence 2026-12-22: x = -290 on a 360 viewBox).
      const zeroX = left + (-lo / span) * innerW;
      svgEl('line', { x1: zeroX, y1: top, x2: zeroX, y2: top + innerH, class: 'a2ui-chart-baseline' }, svg);
      const rowH = Math.min(26, innerH / labels.length);
      labels.forEach((label, ci) => {
        const y = top + ci * rowH;
        svgEl('line', { x1: left, y1: y + rowH - 0.5, x2: left + innerW, y2: y + rowH - 0.5, class: 'a2ui-chart-gridrow' }, svg);
        const rowLabel = svgEl('text', { x: left - 4, y: y + rowH / 2 + 3, class: 'a2ui-chart-label', 'text-anchor': 'end' }, svg);
        rowLabel.textContent = truncate(label, 14);
        series.forEach((s, si) => {
          const value = s.values[ci] ?? null;
          if (value === null) return;
          const width = Math.max(1, (Math.abs(value) / span) * (innerW - 4));
          const rect = svgEl('rect', {
            x: value >= 0 ? zeroX : zeroX - width,
            y: y + 3, width, height: Math.max(2, rowH - 8), rx: 2,
            class: `${seriesClass(si)} a2ui-chart-bar${dim(state, label)}`,
          }, svg);
          titleFor(rect, valueLabel(state, label, s.name, value));
          attach(rect, () => fire(state, label, s.name, value));
        });
      });
    } else {
      const zeroY = top + (hi / span) * innerH;
      svgEl('line', { x1: left, y1: zeroY, x2: left + innerW, y2: zeroY, class: 'a2ui-chart-baseline' }, svg);
      const slot = innerW / labels.length;
      const barW = Math.max(2, (slot - 3) / series.length);
      const step = tickStep(slot, labels);
      labels.forEach((label, ci) => {
        series.forEach((s, si) => {
          const value = s.values[ci] ?? null;
          if (value === null) return;
          const barH = Math.max(1, (Math.abs(value) / span) * innerH);
          const y = value >= 0 ? zeroY - barH : zeroY;
          const rect = svgEl('rect', {
            x: left + ci * slot + si * barW + 1, y,
            width: Math.max(1, barW - 2), height: barH,
            class: `${seriesClass(si)} a2ui-chart-bar${dim(state, label)}`,
          }, svg);
          titleFor(rect, valueLabel(state, label, s.name, value));
          attach(rect, () => fire(state, label, s.name, value));
        });
        if (ci % step === 0) {
          const tick = svgEl('text', { x: left + ci * slot + slot / 2, y: top + innerH + 14, class: 'a2ui-chart-label', 'text-anchor': 'middle' }, svg);
          tick.textContent = truncate(label, 9);
        }
      });
    }
    if (series.length > 1) legend(panel, series);
  };
}

/** Stacked bars: one column per category, segments carry the series color. */
function drawStackedBars(state: DrawState, panel: HTMLElement): void {
  const { labels, series } = seriesOf(state.payload);
  if (labels.length === 0 || series.length === 0) {
    drawAsTable(panel, state.payload);
    return;
  }
  const top = 10;
  const left = 30;
  const height = 190;
  const innerW = 360 - left - 6;
  const innerH = height - top - 32;
  const svg = newSvg(panel, height, state.payload.title ?? 'Chart');
  const totals = labels.map((_, ci) => series.reduce((sum, s) => sum + (s.values[ci] ?? 0), 0));
  const max = Math.max(...totals, 1);
  const slot = innerW / labels.length;
  const step = tickStep(slot, labels);
  labels.forEach((label, ci) => {
    let yCursor = top + innerH;
    series.forEach((s, si) => {
      const value = s.values[ci] ?? null;
      if (value === null) return;
      const barH = (value / max) * innerH;
      yCursor -= barH;
      const rect = svgEl('rect', {
        x: left + ci * slot + 1, y: yCursor, width: Math.max(1, slot - 3), height: Math.max(1, barH),
        class: `${seriesClass(si)} a2ui-chart-bar${dim(state, label)}`,
      }, svg);
      titleFor(rect, valueLabel(state, label, s.name, value));
      attach(rect, () => fire(state, label, s.name, value));
    });
    if (ci % step === 0) {
      const tick = svgEl('text', { x: left + ci * slot + slot / 2, y: top + innerH + 14, class: 'a2ui-chart-label', 'text-anchor': 'middle' }, svg);
      tick.textContent = truncate(label, 9);
    }
  });
  if (series.length > 1) legend(panel, series);
}

/** Line and area: one path per series, a dot per point. */
function drawLines(area: boolean) {
  return (state: DrawState, panel: HTMLElement): void => {
    const { labels, series } = seriesOf(state.payload);
    if (labels.length === 0 || series.length === 0) {
      drawAsTable(panel, state.payload);
      return;
    }
    const top = 12;
    const left = 30;
    const height = 190;
    const innerW = 360 - left - 8;
    const innerH = height - top - 32;
    const svg = newSvg(panel, height, state.payload.title ?? 'Chart');
    // The same signed domain as the bars: the zero line stands where zero is.
    const values = series.flatMap((s) => s.values.filter((v): v is number => v !== null));
    const hi = Math.max(0, ...values);
    const lo = Math.min(0, ...values);
    const span = hi - lo === 0 ? 1 : hi - lo;
    const xAt = (index: number): number => left + (labels.length === 1 ? innerW / 2 : (index / (labels.length - 1)) * innerW);
    const yAt = (value: number): number => top + ((hi - value) / span) * innerH;
    if (lo < 0) {
      svgEl('line', { x1: left, y1: yAt(0), x2: left + innerW, y2: yAt(0), class: 'a2ui-chart-baseline' }, svg);
    }
    series.forEach((s, si) => {
      const points = s.values
        .map((value, index) => ({ value, index }))
        .filter((entry): entry is { value: number; index: number } => entry.value !== null);
      if (points.length === 0) return;
      const path = points
        .map(({ value, index }, i) => `${i === 0 ? 'M' : 'L'} ${xAt(index).toFixed(1)} ${yAt(value).toFixed(1)}`)
        .join(' ');
      const last = points[points.length - 1];
      const first = points[0];
      if (last === undefined || first === undefined) return;
      if (area) {
        const areaD = `${path} L ${xAt(last.index).toFixed(1)} ${(top + innerH).toFixed(1)} L ${xAt(first.index).toFixed(1)} ${(top + innerH).toFixed(1)} Z`;
        svgEl('path', { d: areaD, class: `${seriesClass(si)} a2ui-chart-area${dim(state, labels[first.index] ?? '')}` }, svg);
      }
      svgEl('path', { d: path, class: `${seriesClass(si)} a2ui-chart-line${dim(state, labels[first.index] ?? '')}` }, svg);
      points.forEach(({ value, index }) => {
        const circle = svgEl('circle', {
          cx: xAt(index), cy: yAt(value), r: 3,
          class: `${seriesClass(si)} a2ui-chart-point${dim(state, labels[index] ?? '')}`,
        }, svg);
        titleFor(circle, valueLabel(state, labels[index] ?? '', s.name, value));
        attach(circle, () => fire(state, labels[index] ?? '', s.name, value));
      });
    });
    const pitch = labels.length > 1 ? innerW / (labels.length - 1) : innerW;
    const step = tickStep(pitch, labels);
    labels.forEach((label, ci) => {
      if (ci % step !== 0) return;
      const tick = svgEl('text', { x: xAt(ci), y: top + innerH + 14, class: 'a2ui-chart-label', 'text-anchor': 'middle' }, svg);
      tick.textContent = truncate(label, 9);
    });
    if (series.length > 1) legend(panel, series);
  };
}

/** Pie and donut: one arc per datum, labels outside when they fit. */
function drawPie(donut: boolean) {
  return (state: DrawState, panel: HTMLElement): void => {
    const data = state.payload.data ?? [];
    const totalValue = data.reduce((sum, entry) => sum + entry.value, 0);
    if (data.length === 0 || totalValue <= 0) {
      drawAsTable(panel, state.payload);
      return;
    }
    const svg = newSvg(panel, 210, state.payload.title ?? 'Chart');
    const cx = 180;
    const cy = 100;
    const outer = 76;
    const inner = donut ? outer * 0.55 : 0;
    let angle = -Math.PI / 2;
    data.forEach((entry, index) => {
      const sweep = (entry.value / totalValue) * Math.PI * 2;
      const name = entry.label === '' ? 'Slice' : entry.label;
      const el = svgEl('path', {
        d: arcPath(cx, cy, outer, inner, angle, angle + sweep),
        class: `${seriesClass(index)} a2ui-chart-slice${dim(state, entry.label)}`,
      }, svg);
      titleFor(el, `${name}: ${valueText(state, entry.value)}`);
      attach(el, () => fire(state, entry.label, '', entry.value));
      angle += sweep;
    });
    if (data.length <= 6) {
      let labelAngle = -Math.PI / 2;
      data.forEach((entry) => {
        const sweep = (entry.value / totalValue) * Math.PI * 2;
        const mid = labelAngle + sweep / 2;
        const lx = cx + Math.cos(mid) * (outer + 12);
        const ly = cy + Math.sin(mid) * (outer + 12);
        const anchor = Math.cos(mid) > 0.2 ? 'start' : Math.cos(mid) < -0.2 ? 'end' : 'middle';
        const label = svgEl('text', { x: lx, y: ly + 3, class: 'a2ui-chart-label', 'text-anchor': anchor }, svg);
        label.textContent = truncate(entry.label, 10);
        labelAngle += sweep;
      });
    }
    if (donut && state.payload.title !== undefined) {
      const center = svgEl('text', { x: cx, y: cy + 4, class: 'a2ui-chart-center', 'text-anchor': 'middle' }, svg);
      center.textContent = truncate(state.payload.title, 18);
    }
    if (donut) {
      const total = svgEl('text', { x: cx, y: cy + (state.payload.title !== undefined ? 20 : 4), class: 'a2ui-chart-total', 'text-anchor': 'middle' }, svg);
      total.textContent = valueText(state, totalValue);
    }
  };
}

/** Funnel: stages sized by their value, widest first is NOT assumed — order is the model's claim. */
function drawFunnel(state: DrawState, panel: HTMLElement): void {
  const data = state.payload.data ?? [];
  if (data.length === 0) {
    drawAsTable(panel, state.payload);
    return;
  }
  const barH = 20;
  const gap = 8;
  const height = Math.max(80, data.length * (barH + gap) + 12);
  const svg = newSvg(panel, height, state.payload.title ?? 'Funnel');
  const max = Math.max(...data.map((entry) => entry.value), 1);
  data.forEach((entry, index) => {
    const w = Math.max(8, (entry.value / max) * 330);
    const x = (360 - w) / 2;
    const y = 6 + index * (barH + gap);
      const name = entry.label === '' ? 'Stage' : entry.label;
    const rect = svgEl('rect', {
      x, y, width: w, height: barH, rx: 3,
      class: `${seriesClass(index)} a2ui-chart-bar${dim(state, entry.label)}`,
    }, svg);
    titleFor(rect, `${name}: ${valueText(state, entry.value)}`);
    attach(rect, () => fire(state, entry.label, '', entry.value));
    const label = svgEl('text', { x: 180, y: y + barH / 2 + 4, class: 'a2ui-chart-label a2ui-on-bar', 'text-anchor': 'middle' }, svg);
    label.textContent = truncate(entry.label, 22);
  });
}

/** Scatter: circles on the declared axes. */
function drawScatter(state: DrawState, panel: HTMLElement): void {
  const points = state.payload.points ?? [];
  if (points.length === 0) {
    drawAsTable(panel, state.payload);
    return;
  }
  const top = 12;
  const left = 34;
  const bottom = 26;
  const height = 200;
  const innerW = 360 - left - 10;
  const innerH = height - top - bottom;
  const svg = newSvg(panel, height, state.payload.title ?? 'Scatter');
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const minX = Math.min(...xs, 0);
  const maxX = Math.max(...xs, 1);
  const minY = Math.min(...ys, 0);
  const maxY = Math.max(...ys, 1);
  points.forEach((p, index) => {
    const cx = left + ((p.x - minX) / Math.max(maxX - minX, 1)) * innerW;
    const cy = top + innerH - ((p.y - minY) / Math.max(maxY - minY, 1)) * innerH;
    const r = p.size !== undefined ? Math.max(3, Math.min(9, 3 + p.size / 10)) : 4;
      const name = p.label ?? 'Point';
    const circle = svgEl('circle', { cx, cy, r, class: `a2ui-series-0 a2ui-chart-point` }, svg);
    titleFor(circle, `${name}${p.series === undefined ? '' : ` · ${p.series}`}: (${p.x}, ${p.y})`);
    attach(circle, () => fire(state, p.label ?? '', p.series ?? '', p.y));
  });
}

/** A family the SVG cannot draw reads as its data, never as an empty frame. */
function drawAsTable(panel: HTMLElement, payload: CanonicalChartPayload): void {
  const table = chartTable(payload);
  const el = panel.createEl('table', { cls: 'a2ui-chart-table' });
  const head = el.createEl('thead').createEl('tr');
  for (const cell of table.header) head.createEl('th', { text: cell });
  const body = el.createEl('tbody');
  for (const row of table.rows) {
    const tr = body.createEl('tr');
    for (const cell of row) tr.createEl('td', { text: cell });
  }
}

function selectionChip(panel: HTMLElement, state: DrawState): void {
  const chip = panel.createDiv('a2ui-chart-selection');
  chip.createSpan({ text: state.selected, cls: 'a2ui-chart-selection-label' });
  const clear = chip.createEl('button', { cls: 'a2ui-chart-selection-clear', attr: { 'aria-label': `Clear selection: ${state.selected}` } });
  clear.setText('×');
  clear.addEventListener('click', () => state.ctx.select?.(''));
}

function legend(panel: HTMLElement, series: SeriesSpec[]): void {
  const row = panel.createDiv('a2ui-chart-legend');
  series.forEach((s, index) => {
    const chip = row.createSpan({ cls: 'a2ui-chart-legend-chip' });
    chip.createSpan({ cls: `a2ui-chart-swatch ${seriesClass(index)}` });
    chip.createSpan({ text: s.name === '' ? 'Series' : s.name });
  });
}

function arcPath(cx: number, cy: number, outer: number, inner: number, from: number, to: number): string {
  const large = to - from > Math.PI ? 1 : 0;
  const x1 = cx + Math.cos(from) * outer;
  const y1 = cy + Math.sin(from) * outer;
  const x2 = cx + Math.cos(to) * outer;
  const y2 = cy + Math.sin(to) * outer;
  if (inner <= 0) {
    return `M ${cx} ${cy} L ${x1.toFixed(2)} ${y1.toFixed(2)} A ${outer} ${outer} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} Z`;
  }
  const x3 = cx + Math.cos(to) * inner;
  const y3 = cy + Math.sin(to) * inner;
  const x4 = cx + Math.cos(from) * inner;
  const y4 = cy + Math.sin(from) * inner;
  return `M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${outer} ${outer} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} L ${x3.toFixed(2)} ${y3.toFixed(2)} A ${inner} ${inner} 0 ${large} 0 ${x4.toFixed(2)} ${y4.toFixed(2)} Z`;
}