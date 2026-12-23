/**
 * SOURCE BINDING (spec vocabulary) — ported from
 * the Vinkius web app (logic identical).
 *
 * Every type here is the PARSED, defensive form of what the model emits inside
 * a bound block. Parsing follows the canonical layer's law: nothing is guessed,
 * nothing invented — a spec that does not resolve is dropped, never repaired
 * with fabricated meaning. All parsers return null/undefined on anything that
 * is not the taught shape, so an unresolvable binding degrades to a dropped
 * block instead of a half-invented one.
 */

import { isPlainObject } from '../canonical/helpers';

/** A dotted path into a JSON payload: `items`, `billing_details.name`, `refunds.0.reason`. */
export type FieldPath = readonly string[];

export function parseFieldPath(value: unknown): FieldPath | null {
  if (typeof value !== 'string') return null;
  const path = value
    .split('.')
    .map((segment) => segment.trim())
    .filter(Boolean);
  return path.length > 0 ? path : null;
}

/**
 * How a grouping derives its key: the field's raw value, or a date bucket
 * (`day` | `month` | `year`) over a timestamp field — the deterministic route
 * to a time series, because a raw timestamp would group every instant alone.
 * A bare path string is the raw-value form.
 */
export type DateBucket = 'day' | 'month' | 'year';

export interface GroupSpec {
  readonly field: FieldPath;
  readonly date?: DateBucket;
}

const DATE_BUCKETS: ReadonlySet<string> = new Set(['day', 'month', 'year']);

export function isDateBucket(value: unknown): value is DateBucket {
  return typeof value === 'string' && DATE_BUCKETS.has(value);
}

export function parseGroupSpec(value: unknown): GroupSpec | null {
  const path = parseFieldPath(value);
  if (path) return { field: path };
  if (!isPlainObject(value)) return null;
  const field = parseFieldPath(value.field);
  if (!field) return null;
  const date = typeof value.date === 'string' && DATE_BUCKETS.has(value.date)
    ? (value.date as DateBucket)
    : undefined;
  return { field, ...(date ? { date } : {}) };
}

/** One display format. Raw values stay recorded; formats make units readable. */
export type FormatSpec =
  | { readonly kind: 'date' }
  | { readonly kind: 'datetime' }
  | { readonly kind: 'currency'; readonly code: string; readonly scale: number }
  | { readonly kind: 'number'; readonly decimals: number; readonly unit: string };

const CURRENCY_CODE = /^[A-Za-z]{3,8}$/;

export function parseFormat(value: unknown): FormatSpec | undefined {
  if (value === 'date') return { kind: 'date' };
  if (value === 'datetime') return { kind: 'datetime' };
  if (typeof value !== 'string' && !isPlainObject(value)) return undefined;
  const record = isPlainObject(value) ? value : {};
  const kind = typeof record.kind === 'string' ? record.kind : '';
  if (kind === 'date' || kind === 'datetime') return { kind };
  if (kind === 'currency') {
    const code = typeof record.code === 'string' && CURRENCY_CODE.test(record.code)
      ? record.code.toUpperCase()
      : '';
    if (!code) return undefined;
    const scale = typeof record.scale === 'number' && Number.isFinite(record.scale) && record.scale > 0
      ? record.scale
      : 1;
    return { kind: 'currency', code, scale };
  }
  if (kind === 'number') {
    const decimals = typeof record.decimals === 'number'
      && Number.isInteger(record.decimals) && record.decimals >= 0 && record.decimals <= 6
      ? record.decimals
      : 2;
    const unit = typeof record.unit === 'string' ? record.unit.slice(0, 12) : '';
    return { kind: 'number', decimals, unit };
  }
  return undefined;
}

/** Exact-record selection: one field equal to one value, or to any of a set. */
export interface WhereSpec {
  readonly field: FieldPath;
  readonly is?: string | number | boolean;
  readonly in?: readonly (string | number | boolean)[];
}

export function parseWhere(value: unknown): WhereSpec | undefined {
  if (!isPlainObject(value)) return undefined;
  const field = parseFieldPath(value.field);
  if (!field) return undefined;
  const is = ['string', 'number', 'boolean'].includes(typeof value.is)
    ? (value.is as string | number | boolean)
    : undefined;
  const inSet = Array.isArray(value.in)
    ? value.in.filter((entry): entry is string | number | boolean =>
      ['string', 'number', 'boolean'].includes(typeof entry))
    : undefined;
  if (is === undefined && (inSet === undefined || inSet.length === 0)) return undefined;
  return { field, ...(is !== undefined ? { is } : {}), ...(inSet ? { in: inSet } : {}) };
}

/**
 * A LIVE FILTER: one record field narrowed by a value the user controls. The
 * value is bound to the surface's data model (a Select, a SegmentedControl, a
 * DateRangePicker, a chart selection), so it arrives here already resolved to
 * what the control holds right now. Its shape picks the match:
 *
 *   - a string, number or boolean: the field equals it (text compares
 *     case-insensitively);
 *   - a list of such values: the field is any of them;
 *   - a two-entry `[low, high]` of numbers: the field lies in that range;
 *   - a two-entry `[from, to]` of dates: the field's instant falls on those
 *     days, inclusive (either end may be empty for an open range).
 *
 * An empty value ('' / null / [] / ['', '']) means "no filter": a control the
 * user cleared shows everything, never nothing.
 */
export type FilterValue =
  | { readonly kind: 'equals'; readonly value: string | number | boolean }
  | { readonly kind: 'in'; readonly values: readonly (string | number | boolean)[] }
  | { readonly kind: 'range'; readonly low: number; readonly high: number }
  | { readonly kind: 'dates'; readonly from: number | null; readonly to: number | null };

export interface FilterSpec {
  readonly field: FieldPath;
  readonly match: FilterValue;
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}/;
const DAY_MS = 86_400_000;

function isScalar(value: unknown): value is string | number | boolean {
  return (typeof value === 'string' && value.trim() !== '')
    || (typeof value === 'number' && Number.isFinite(value))
    || typeof value === 'boolean';
}

/** The UTC start of the day an ISO date names, or null for an empty or unparseable end. */
function dayStart(value: unknown): number | null {
  if (typeof value !== 'string' || !ISO_DAY.test(value)) return null;
  const time = Date.parse(`${value.slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(time) ? time : null;
}

function parseFilterValue(value: unknown): FilterValue | null {
  if (isScalar(value)) return { kind: 'equals', value };
  if (!Array.isArray(value)) return null;
  if (value.length === 2) {
    const low: unknown = value[0];
    const high: unknown = value[1];
    if (typeof low === 'number' && typeof high === 'number' && Number.isFinite(low) && Number.isFinite(high)) {
      return { kind: 'range', low: Math.min(low, high), high: Math.max(low, high) };
    }
    const dated = value.every((end) => end === '' || end === null || (typeof end === 'string' && ISO_DAY.test(end)));
    if (dated && value.some((end) => typeof end === 'string' && end !== '')) {
      const from = dayStart(low);
      const to = dayStart(high);
      return { kind: 'dates', from, to: to === null ? null : to + DAY_MS - 1 };
    }
  }
  const values = value.filter(isScalar);
  return values.length > 0 ? { kind: 'in', values } : null;
}

/**
 * The active filters of a block. A filter whose value is empty, or whose value
 * is still an unresolved binding (an object), is inactive and dropped here.
 */
export function parseFilters(value: unknown): FilterSpec[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!isPlainObject(entry)) return [];
    const field = parseFieldPath(entry.field);
    const match = field ? parseFilterValue(entry.value) : null;
    return field && match ? [{ field, match }] : [];
  });
}

export interface SortSpec {
  readonly field: FieldPath;
  readonly order: 'asc' | 'desc';
}

export function parseSort(value: unknown): SortSpec | undefined {
  if (!isPlainObject(value)) return undefined;
  const field = parseFieldPath(value.field);
  if (!field) return undefined;
  return { field, order: value.order === 'desc' ? 'desc' : 'asc' };
}

/**
 * One table column. A single `field` shows that value; `fields` joins several
 * (brand + last4 into one readable cell). The label defaults to the humanized
 * field name so a projection the model left unlabeled still reads well.
 *
 * `lookup` resolves an id to a name held by ANOTHER source: a charge row carries
 * `cus_acme`, and the customers directory carries the name. The host reads the
 * column's first field, finds the record whose `on` matches it in the `from`
 * source, and shows that record's `field` instead — so the user reads "Acme
 * Corp", not "cus_acme". A lookup that cannot resolve degrades to the raw id
 * rather than dropping the column.
 */
export interface LookupSpec {
  /** The directory source to read the display value from. */
  readonly from: string;
  /** The path in the directory record that matches the column's own value. */
  readonly on: FieldPath;
  /** The path in the directory record to display. */
  readonly field: FieldPath;
}

export interface ColumnSpec {
  readonly fields: readonly FieldPath[];
  readonly label: string;
  readonly join: string;
  readonly format?: FormatSpec;
  readonly lookup?: LookupSpec;
  /** A record path holding the cell's link (an http(s) URL); the cell opens it. */
  readonly href?: FieldPath;
}

const DEFAULT_JOIN = ' ';

function parseLookupSpec(value: unknown): LookupSpec | null {
  if (!isPlainObject(value)) return null;
  const from = typeof value.from === 'string' && value.from.trim().length > 0 && value.from.trim().length <= 100
    ? value.from.trim()
    : null;
  const on = parseFieldPath(value.on);
  const field = parseFieldPath(value.field);
  if (!from || !on || !field) return null;
  return { from, on, field };
}

export function parseColumn(value: unknown): ColumnSpec | null {
  if (typeof value === 'string') {
    const field = parseFieldPath(value);
    return field ? { fields: [field], label: '', join: DEFAULT_JOIN } : null;
  }
  if (!isPlainObject(value)) return null;
  const single = parseFieldPath(value.field);
  const many = Array.isArray(value.fields)
    ? value.fields.map(parseFieldPath).filter((path): path is FieldPath => path !== null)
    : [];
  const fields = single ? [single] : many;
  if (fields.length === 0) return null;
  const label = typeof value.label === 'string' ? value.label.slice(0, 80) : '';
  const join = typeof value.join === 'string' && value.join.length <= 4 ? value.join : DEFAULT_JOIN;
  const lookup = parseLookupSpec(value.lookup);
  const href = parseFieldPath(value.href);
  return {
    fields,
    label,
    join,
    ...structuredFormat(value.format),
    ...(lookup ? { lookup } : {}),
    ...(href ? { href } : {}),
  };
}

/**
 * Period-over-period comparison — the difference between a dashboard that
 * reports the present and one that says whether the business is moving. The host
 * buckets the records by `field`/`bucket`, takes the latest bucket as the
 * headline and the one before it as the comparison, and the stat renders as
 * "value" plus a hint ("+12.4% vs ago") with the trend arrow.
 */
export interface DeltaSpec {
  /** The date path to bucket the records by. */
  readonly field: FieldPath;
  readonly bucket: DateBucket;
}

/**
 * One headline metric, computed by the host over the bound records.
 *
 * `source` points this ONE metric at a different tool than the block's own —
 * that is how a single KPI strip tells a story that spans the user's connectors
 * (gross from the charges tool, refunds from the refunds tool, recurring from
 * the subscriptions tool) instead of becoming one tile per tool.
 */
export interface MetricSpec {
  readonly label: string;
  readonly op: 'count' | 'sum' | 'avg' | 'min' | 'max';
  readonly field?: FieldPath;
  readonly where?: WhereSpec;
  readonly groupBy?: GroupSpec;
  readonly format?: FormatSpec;
  readonly source?: string;
  readonly delta?: DeltaSpec;
}

const METRIC_OPS: ReadonlySet<string> = new Set(['count', 'sum', 'avg', 'min', 'max']);

function parseDeltaSpec(value: unknown): DeltaSpec | null {
  if (!isPlainObject(value)) return null;
  const field = parseFieldPath(value.field);
  if (!field) return null;
  return isDateBucket(value.bucket) ? { field, bucket: value.bucket } : null;
}

export function parseMetric(value: unknown): MetricSpec | null {
  if (!isPlainObject(value)) return null;
  const label = typeof value.label === 'string' ? value.label.slice(0, 80) : '';
  const op = typeof value.op === 'string' && METRIC_OPS.has(value.op)
    ? (value.op as MetricSpec['op'])
    : null;
  if (!label || !op) return null;
  const field = parseFieldPath(value.field);
  const groupBy = parseGroupSpec(value.groupBy);
  const needsField = op === 'sum' || op === 'avg' || op === 'min' || op === 'max';
  if (needsField && !field) return null;
  const source = typeof value.source === 'string' && value.source.trim().length > 0 && value.source.trim().length <= 100
    ? value.source.trim()
    : undefined;
  const delta = parseDeltaSpec(value.delta);
  return {
    label,
    op,
    ...(field ? { field } : {}),
    ...structuredWhere(value.where),
    ...(groupBy ? { groupBy } : {}),
    ...structuredFormat(value.format),
    ...(source ? { source } : {}),
    ...(delta ? { delta } : {}),
  };
}

/** The aggregation behind a bound chart series: records per group, or a field total. */
export type ChartValueSpec =
  | { readonly op: 'count' }
  | { readonly op: 'sum' | 'avg'; readonly field: FieldPath; readonly scale: number };

export function parseChartValue(value: unknown): ChartValueSpec | null {
  if (value === 'count') return { op: 'count' };
  if (!isPlainObject(value)) return null;
  const op = value.op === 'sum' || value.op === 'avg' ? value.op : null;
  const field = parseFieldPath(value.field);
  if (!op || !field) return null;
  const scale = typeof value.scale === 'number' && Number.isFinite(value.scale) && value.scale > 0
    ? value.scale
    : 1;
  return { op, field, scale };
}

function structuredWhere(value: unknown): { where: WhereSpec } | Record<string, never> {
  const where = parseWhere(value);
  return where ? { where } : {};
}

function structuredFormat(value: unknown): { format: FormatSpec } | Record<string, never> {
  const format = parseFormat(value);
  return format ? { format } : {};
}