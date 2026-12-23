/**
 * The chart primitive's semantic contract and its canonicalization. Ported from
 * the Vinkius web app (logic identical).
 *
 * THE CONTRACT IS SEMANTIC: the model declares the data and the chart family;
 * the host composes every visual (axes, series, tooltips, colors, motion). A
 * raw visual-library `option` never enters the channel. Families and the data
 * each one reads:
 *
 *   bar · line · area · horizontalBar · stackedBar
 *       `data: [{label, value}]` (one series) or
 *       `categories: [..] + series: [{name, values: [..]}]` (several)
 *   pie · donut · funnel · waterfall · treemap       `data: [{label, value, children?}]`
 *   scatter                                           `points: [{x, y, size?, label?, series?}]`
 *   radar          `indicators: [{name, max?}] + series: [{name, values}]`
 *   heatmap        `cells: [{x, y, value}]`
 *   sankey         `links: [{source, target, value}]`
 *   gauge          `value` with `min?`/`max?` (or the first `data` entry)
 */

import { isPlainObject } from './helpers';

export const CHART_KINDS = [
  'bar', 'line', 'area', 'horizontalBar', 'stackedBar',
  'pie', 'donut', 'funnel', 'waterfall', 'treemap',
  'scatter', 'radar', 'heatmap', 'sankey', 'gauge',
] as const;

export type ChartKind = (typeof CHART_KINDS)[number];

const KIND_SET: ReadonlySet<string> = new Set(CHART_KINDS);
/** The model's synonyms for a family, read as the family itself. */
const KIND_ALIASES: Readonly<Record<string, ChartKind>> = {
  column: 'bar', columns: 'bar', bars: 'bar', hbar: 'horizontalBar', horizontal: 'horizontalBar',
  stacked: 'stackedBar', doughnut: 'donut', ring: 'donut', bubble: 'scatter', spider: 'radar',
  matrix: 'heatmap', flow: 'sankey', meter: 'gauge', lines: 'line', areas: 'area',
};

export interface ChartDatum {
  readonly label: string;
  readonly value: number;
  /** Nested parts, for a treemap hierarchy. */
  readonly children?: readonly ChartDatum[];
}

export interface ChartSeries {
  readonly name: string;
  readonly values: readonly (number | null)[];
}

export interface ChartPoint {
  readonly x: number;
  readonly y: number;
  readonly size?: number;
  readonly label?: string;
  readonly series?: string;
}

export interface ChartCell {
  readonly x: string;
  readonly y: string;
  readonly value: number;
}

export interface ChartLink {
  readonly source: string;
  readonly target: string;
  readonly value: number;
}

export interface ChartIndicator {
  readonly name: string;
  readonly max?: number;
}

export interface CanonicalChartPayload {
  readonly kind: ChartKind;
  readonly title?: string;
  /** A unit suffix the host appends to values in labels and tooltips ("%", "ms", "USD"). */
  readonly unit?: string;
  readonly data?: readonly ChartDatum[];
  readonly categories?: readonly string[];
  readonly series?: readonly ChartSeries[];
  readonly points?: readonly ChartPoint[];
  readonly cells?: readonly ChartCell[];
  readonly links?: readonly ChartLink[];
  readonly indicators?: readonly ChartIndicator[];
  readonly value?: number;
  readonly min?: number;
  readonly max?: number;
}

const MAX_ITEMS = 500;
const MAX_SERIES = 12;

/**
 * The plottable number inside a display string: a bare number, or the numeric
 * token of "85%", "$1,234.50", "16.7 °C" (either decimal convention).
 */
export function chartNumericValue(raw: unknown): number | null {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  if (typeof raw !== 'string') return null;
  const match = /-?(?:\d{1,3}(?:[.,]\d{3})+|\d+)(?:[.,]\d+)?/.exec(raw);
  if (!match) return null;
  const token = match[0];
  const comma = token.lastIndexOf(',');
  const dot = token.lastIndexOf('.');
  let normalized = token;
  if (comma >= 0 && dot >= 0) {
    normalized = comma > dot ? token.replace(/\./g, '').replace(',', '.') : token.replace(/,/g, '');
  } else if (comma >= 0) {
    const parts = token.split(',');
    const integer = (parts[0] ?? '').replace('-', '');
    const second = parts[1];
    const grouped = parts.length > 2 || (second !== undefined && second.length === 3 && integer !== '0');
    normalized = grouped ? parts.join('') : token.replace(',', '.');
  } else if ((token.match(/\./g) ?? []).length > 1) {
    const parts = token.split('.');
    if (!parts.slice(1).every((part) => part.length === 3)) return null;
    normalized = parts.join('');
  }
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

function text(value: unknown, max = 120): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : typeof value === 'number' ? String(value) : '';
}

function kindOf(value: unknown): ChartKind | null {
  if (typeof value !== 'string') return null;
  if (KIND_SET.has(value)) return value as ChartKind;
  const lower = value.trim().toLowerCase();
  const exact = CHART_KINDS.find((kind) => kind.toLowerCase() === lower);
  return exact ?? KIND_ALIASES[lower] ?? null;
}

function datum(item: unknown, depth = 0): ChartDatum | null {
  if (typeof item === 'number' || typeof item === 'string') {
    const value = chartNumericValue(item);
    return value === null ? null : { label: '', value };
  }
  if (!isPlainObject(item)) return null;
  const label = text(item.label ?? item.name);
  const children = depth < 3 && Array.isArray(item.children)
    ? item.children.slice(0, MAX_ITEMS).map((child) => datum(child, depth + 1)).filter((child): child is ChartDatum => child !== null)
    : [];
  const own = chartNumericValue(item.value);
  const value = own ?? (children.length > 0 ? children.reduce((sum, child) => sum + child.value, 0) : null);
  if (value === null) return null;
  return { label, value, ...(children.length > 0 ? { children } : {}) };
}

function data(raw: unknown): ChartDatum[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const entries = raw.slice(0, MAX_ITEMS).map((item) => datum(item));
  const kept = entries.filter((entry): entry is ChartDatum => entry !== null);
  return kept.length === entries.length ? kept : null;
}

function seriesList(raw: unknown): ChartSeries[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const list = raw.slice(0, MAX_SERIES).flatMap((entry, index) => {
    if (!isPlainObject(entry)) return [];
    const values = Array.isArray(entry.values) ? entry.values : Array.isArray(entry.data) ? entry.data : null;
    if (!values) return [];
    return [{
      name: text(entry.name ?? entry.label) || `${index + 1}`,
      values: values.slice(0, MAX_ITEMS).map((value) => chartNumericValue(value)),
    }];
  });
  return list.length > 0 && list.some((entry) => entry.values.some((value) => value !== null)) ? list : null;
}

function strings(raw: unknown): string[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  return raw.slice(0, MAX_ITEMS).map((value) => text(value));
}

function points(raw: unknown): ChartPoint[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const list = raw.slice(0, MAX_ITEMS).flatMap((entry) => {
    if (!isPlainObject(entry)) return [];
    const x = chartNumericValue(entry.x);
    const y = chartNumericValue(entry.y);
    if (x === null || y === null) return [];
    const size = chartNumericValue(entry.size);
    const label = text(entry.label ?? entry.name);
    const series = text(entry.series ?? entry.group);
    return [{ x, y, ...(size !== null ? { size } : {}), ...(label ? { label } : {}), ...(series ? { series } : {}) }];
  });
  return list.length > 0 ? list : null;
}

function cells(raw: unknown): ChartCell[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const list = raw.slice(0, 2_000).flatMap((entry) => {
    if (!isPlainObject(entry)) return [];
    const value = chartNumericValue(entry.value);
    const x = text(entry.x);
    const y = text(entry.y);
    return value === null || !x || !y ? [] : [{ x, y, value }];
  });
  return list.length > 0 ? list : null;
}

function links(raw: unknown): ChartLink[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const list = raw.slice(0, MAX_ITEMS).flatMap((entry) => {
    if (!isPlainObject(entry)) return [];
    const value = chartNumericValue(entry.value);
    const source = text(entry.source ?? entry.from);
    const target = text(entry.target ?? entry.to);
    return value === null || !source || !target || source === target ? [] : [{ source, target, value }];
  });
  return list.length > 0 ? list : null;
}

function indicators(raw: unknown): ChartIndicator[] | null {
  if (!Array.isArray(raw) || raw.length < 3) return null;
  const list = raw.slice(0, 16).flatMap((entry) => {
    if (typeof entry === 'string') return entry.trim() ? [{ name: entry.trim() }] : [];
    if (!isPlainObject(entry)) return [];
    const name = text(entry.name ?? entry.label);
    const max = chartNumericValue(entry.max);
    return name ? [{ name, ...(max !== null ? { max } : {}) }] : [];
  });
  return list.length >= 3 ? list : null;
}

/** The fields one family needs, read from the source record; null when it cannot plot. */
function familyFields(kind: ChartKind, source: Record<string, unknown>): Partial<CanonicalChartPayload> | null {
  const entries = data(source.data);
  switch (kind) {
    case 'scatter': {
      const list = points(source.points ?? source.data);
      return list ? { points: list } : null;
    }
    case 'heatmap': {
      const list = cells(source.cells ?? source.data);
      return list ? { cells: list } : null;
    }
    case 'sankey': {
      const list = links(source.links ?? source.data);
      return list ? { links: list } : null;
    }
    case 'radar': {
      const axes = indicators(source.indicators ?? source.categories);
      const list = seriesList(source.series);
      return axes && list ? { indicators: axes, series: list } : null;
    }
    case 'gauge': {
      const value = chartNumericValue(source.value) ?? entries?.[0]?.value ?? null;
      if (value === null) return null;
      const min = chartNumericValue(source.min);
      const max = chartNumericValue(source.max);
      return { value, ...(min !== null ? { min } : {}), ...(max !== null ? { max } : {}), ...(entries ? { data: entries.slice(0, 1) } : {}) };
    }
    case 'bar': case 'line': case 'area': case 'horizontalBar': case 'stackedBar': {
      const categories = strings(source.categories ?? source.labels);
      const list = seriesList(source.series);
      if (categories && list) return { categories, series: list };
      return entries ? { data: entries } : null;
    }
    default:
      return entries ? { data: entries } : null;
  }
}

/**
 * Canonicalize whatever the model authored into the semantic payload. Accepts
 * the shapes models naturally emit (`type`/`kind` in either place, wrapper keys
 * `chart`/`payload` nested or direct) and returns null for anything that does
 * not plot — the caller drops the component rather than draw a broken chart.
 */
export function canonicalChartPayload(input: Record<string, unknown>): CanonicalChartPayload | null {
  const records = [input, input.payload, input.chart].filter(isPlainObject);
  const kind = records
    .map((record) => kindOf(record.kind) ?? (record.type !== 'chart' ? kindOf(record.type) : null))
    .find((candidate): candidate is ChartKind => candidate !== null) ?? 'bar';
  for (const source of records) {
    const fields = familyFields(kind, source);
    if (!fields) continue;
    const title = records.map((record) => text(record.title, 160)).find(Boolean) ?? '';
    const unit = records.map((record) => text(record.unit, 16)).find(Boolean) ?? '';
    return { kind, ...(title ? { title } : {}), ...(unit ? { unit } : {}), ...fields };
  }
  return null;
}