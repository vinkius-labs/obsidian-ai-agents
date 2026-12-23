/**
 * RECORD PROJECTION — the pure core of source binding. Ported from
 * the Vinkius web app (logic identical).
 *
 * One bound block (table, stats, chart, keyValue) plus the records its source
 * resolves to becomes the inline block the renderer draws. The host runs it at
 * delivery for a static answer; the renderer runs the SAME code in the browser
 * for a live one, re-projecting the shipped records whenever a filter bound to
 * the surface's data model changes. One implementation, so a dashboard reads
 * the same numbers on the server and on the screen.
 */

import { asArray, formatNumber, humanize, isPlainObject } from '../canonical/helpers';
import { MAX_ROWS as MAX_TABLE_ROWS } from '../canonical/table';
import { safeExternalHref } from '../canonical/safe-url';
import { formatBoundValue, parseTimestamp, rawToString } from './format';
import {
  applyFilters,
  applySort,
  applyWhere,
  groupKeyOf,
  readPath,
  selectRecords,
  type SourceResolver,
} from './resolve';
import {
  parseChartValue,
  parseColumn,
  parseFieldPath,
  parseFilters,
  parseGroupSpec,
  parseMetric,
  parseSort,
  parseWhere,
  type ColumnSpec,
  type FieldPath,
  type FormatSpec,
  type GroupSpec,
  type MetricSpec,
  type WhereSpec,
} from './types';

/**
 * Group ceilings for DERIVED aggregates (not source rows — those follow the
 * platform's table caps). High enough that a real categorical breakdown is
 * never cut (the observed distributions sit far below), low enough that a
 * groupBy over a near-unique field cannot flood the renderer.
 */
const MAX_CHART_GROUPS = 50;
/** The largest number of entries one grouped bound stats block carries. */
const MAX_STATS_GROUPS = 50;

export type BoundBlockType = 'table' | 'stats' | 'chart' | 'keyValue';

/**
 * The source id a bound block names, when the block IS a bound one. A block
 * that already carries its inline payload is an inline block; binding never
 * overrides values the model supplied directly.
 */
export function boundSourceId(block: Record<string, unknown>): { type: BoundBlockType; id: string } | null {
  const type = block.type;
  if (type !== 'table' && type !== 'stats' && type !== 'chart' && type !== 'keyValue') return null;
  const source = block.source;
  if (typeof source !== 'string' || !source.trim() || source.length > 100) return null;
  return { type, id: source.trim() };
}

function parseLimit(value: unknown): number | undefined {
  if (typeof value !== 'number' || !Number.isInteger(value)) return undefined;
  return Math.min(Math.max(value, 1), MAX_TABLE_ROWS);
}

function columnLabel(column: ColumnSpec): string {
  if (column.label) return column.label;
  const path = column.fields[0] ?? [];
  const last = path[path.length - 1] ?? '';
  return humanize(last);
}

/**
 * A field path that NAMES a moment (`created`, `due_date`, `period_end`) —
 * the heuristic that lets an epoch NUMBER render as a date. Amounts never
 * match (an amount is never called `created_at`), and an explicit format on
 * the column always wins.
 */
const DATEISH_SUFFIX = /(^|_)(at|date|time|due|until|on)$/i;
const DATEISH_WORD = /(created|updated|opened|closed|expires|period_start|period_end|scheduled)/i;

function looksLikeDatePath(path: readonly string[]): boolean {
  const last = path[path.length - 1] ?? '';
  return DATEISH_SUFFIX.test(last) || DATEISH_WORD.test(last);
}

const ISO_DATE_STRING = /^\d{4}-\d{2}-\d{2}([T ]|$)/;

/**
 * BOOLEAN POLARITY — a raw true/false reads as data; a pill reads as state.
 * Which tone the pill earns depends on what the FIELD means: `disputed: true`
 * is bad news, `paid: true` is good, `livemode: false` is just a fact. The
 * field NAME carries that meaning, so the polarity map keys on it — closed on
 * purpose, defaulting to the neutral pair.
 */
const BAD_WHEN_TRUE = /disput|delinq|fraud|overdue|fail|refund|declin|suspend|expired|error|cancel|void/i;
const GOOD_WHEN_TRUE = /paid|active|captur|verified|enabled|complete|succeed|valid|healthy|delivered|renewed|ok$/i;

type CellTone = 'ok' | 'info' | 'warn' | 'bad' | 'mute';

/** A boolean cell leaves the binding layer already shaped as a toned pill. */
function booleanCell(path: readonly string[], value: boolean): { kind: 'text'; text: string; tone: CellTone } {
  const name = path[path.length - 1] ?? '';
  let tone: CellTone;
  if (BAD_WHEN_TRUE.test(name)) tone = value ? 'bad' : 'ok';
  else if (GOOD_WHEN_TRUE.test(name)) tone = value ? 'ok' : 'mute';
  else tone = value ? 'info' : 'mute';
  return { kind: 'text', text: value ? 'Yes' : 'No', tone };
}

type CellResult =
  | string
  | { kind: 'text'; text: string; tone: CellTone; href?: string }
  | { text: string; href: string };

/**
 * The ONE cell formatter for bound primitives: an explicit format wins; a
 * date the source answers as an ISO string humanizes; an epoch NUMBER renders
 * as a date only when the field path names a moment (an amount called
 * `amount` is money, the same number called `created` is a timestamp). A
 * boolean becomes a toned pill; a status word keeps its raw form — the pill
 * layer owns it.
 */
function formatCellAuto(value: unknown, format: FormatSpec | undefined, path: readonly string[]): CellResult {
  if (typeof value === 'boolean') return booleanCell(path, value);
  if (format) return formatBoundValue(value, format);
  if (typeof value === 'string' && ISO_DATE_STRING.test(value) && parseTimestamp(value) !== null) {
    return formatBoundValue(value, { kind: 'date' });
  }
  if (typeof value === 'number' && Number.isFinite(value) && looksLikeDatePath(path)) {
    return formatBoundValue(value, { kind: 'datetime' });
  }
  return formatBoundValue(value, undefined);
}

/** A cell that reads as a measured number (money, counts, percents). */
const NUMERIC_CELL = /^[$€£R$\s]*-?[\d.,]+%?$/;

function isNumericCell(cell: CellResult): boolean {
  const text = typeof cell === 'string' ? cell : cell.text;
  return NUMERIC_CELL.test(text.trim());
}

/** The records a binding addresses, or null when the source resolves to nothing projectable. */
function boundRecords(
  block: Record<string, unknown>,
  resolver: SourceResolver,
): readonly Record<string, unknown>[] | null {
  const payload = resolver.get(String(block.source).trim());
  if (payload === undefined) return null;
  const explicit = parseFieldPath(block.records) ?? undefined;
  const selection = selectRecords(payload, explicit);
  return selection && selection.records.length > 0 ? selection.records : null;
}

function numericValues(
  records: readonly Record<string, unknown>[],
  field: FieldPath,
): number[] {
  return records
    .map((record) => readPath(record, field))
    .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
}

function metricValue(
  metric: MetricSpec,
  records: readonly Record<string, unknown>[],
): { value: number; formatted: string } | null {
  if (metric.op === 'count') {
    return { value: records.length, formatted: String(records.length) };
  }
  if (metric.field === undefined) return null;
  const values = numericValues(records, metric.field);
  if (values.length === 0) return null;
  const aggregated =
    metric.op === 'sum' ? values.reduce((total, value) => total + value, 0)
    : metric.op === 'avg' ? values.reduce((total, value) => total + value, 0) / values.length
    : metric.op === 'min' ? Math.min(...values)
    : Math.max(...values);
  return {
    value: aggregated,
    formatted: metric.format
      ? formatBoundValue(aggregated, metric.format)
      : formatNumber(aggregated),
  };
}

/**
 * The latest bucket vs the one before it — the difference between a dashboard
 * that reports the present and one that says whether the number is moving. The
 * host buckets, picks the two newest, and lets the stat carry the comparison as
 * a hint with its trend arrow. Fewer than two buckets means nothing to compare
 * against: the metric falls back to its plain value rather than inventing a base.
 */
function metricWithDelta(
  metric: MetricSpec,
  records: readonly Record<string, unknown>[],
): { label: string; value: string; hint?: string; trend?: 'up' | 'down' | 'flat' } | null {
  if (metric.delta === undefined || metric.field === undefined) return null;
  const delta = metric.delta;
  const buckets = new Map<string, { records: Record<string, unknown>[]; order: string }>();
  for (const record of records) {
    const key = groupKeyOf(readPath(record, delta.field), { field: delta.field, date: delta.bucket });
    if (!key) continue;
    const group = buckets.get(key.key) ?? { records: [], order: key.order };
    group.records.push(record);
    buckets.set(key.key, group);
  }
  const plain = metricValue(metric, records);
  if (buckets.size < 2) return plain === null ? null : { label: metric.label, value: plain.formatted };

  const ordered = [...buckets.entries()].sort((a, b) => (a[1].order < b[1].order ? -1 : a[1].order > b[1].order ? 1 : 0));
  const latest = ordered[ordered.length - 1];
  const previousBucket = ordered[ordered.length - 2];
  if (latest === undefined || previousBucket === undefined) {
    return plain === null ? null : { label: metric.label, value: plain.formatted };
  }
  const current = metricValue(metric, latest[1].records);
  const previous = metricValue(metric, previousBucket[1].records);
  if (current === null || previous === null) {
    return plain === null ? null : { label: metric.label, value: plain.formatted };
  }
  if (previous.value === 0) {
    return { label: metric.label, value: current.formatted, trend: current.value > 0 ? 'up' : 'flat' };
  }
  const change = ((current.value - previous.value) / Math.abs(previous.value)) * 100;
  const trend: 'up' | 'down' | 'flat' = change > 0 ? 'up' : change < 0 ? 'down' : 'flat';
  return {
    label: metric.label,
    value: current.formatted,
    hint: `${change >= 0 ? '+' : ''}${change.toFixed(1)}% vs ${previousBucket[0]}`,
    trend,
  };
}

/**
 * The records a metric reads from: the metric's own `source` when it names one
 * (a KPI strip spanning several tools), otherwise the block's bound records. An
 * unknown source resolves to nothing and the metric is dropped — the strip never
 * shows a fabricated zero for a tool it could not read.
 */
function metricRecords(
  metric: MetricSpec,
  records: readonly Record<string, unknown>[],
  resolver: SourceResolver,
): readonly Record<string, unknown>[] | null {
  if (!metric.source) return records;
  const payload = resolver.get(metric.source);
  if (payload === undefined) return null;
  const selection = selectRecords(payload, undefined);
  return selection && selection.records.length > 0 ? selection.records : null;
}

function materializeStats(
  block: Record<string, unknown>,
  records: readonly Record<string, unknown>[],
  resolver: SourceResolver,
): Record<string, unknown> | null {
  const metrics = asArray(block.metrics).map(parseMetric).filter((metric): metric is MetricSpec => metric !== null);
  if (metrics.length === 0) return null;
  const stats: { label: string; value: string; hint?: string; trend?: 'up' | 'down' | 'flat' }[] = [];
  for (const metric of metrics) {
    if (metric.delta) {
      const scoped = applyWhere(metricRecords(metric, records, resolver) ?? [], metric.where);
      const computed = metricWithDelta(metric, scoped);
      if (computed) stats.push(computed);
      continue;
    }
    const source = metricRecords(metric, records, resolver);
    if (source === null) continue;
    const scoped = applyWhere(source, metric.where);
    if (metric.groupBy) {
      const groups = new Map<string, { records: Record<string, unknown>[]; order: string }>();
      for (const record of scoped) {
        const key = groupKeyOf(readPath(record, metric.groupBy.field), metric.groupBy);
        if (!key) continue;
        const group = groups.get(key.key) ?? { records: [], order: key.order };
        group.records.push(record);
        groups.set(key.key, group);
      }
      const entries = [...groups.entries()]
        .map(([key, group]) => {
          const computed = metricValue(metric, group.records);
          return computed ? { key, order: group.order, value: computed.value, formatted: computed.formatted } : null;
        })
        .filter((entry): entry is { key: string; order: string; value: number; formatted: string } => entry !== null);
      // A date bucket reads chronologically (it IS a timeline); every other
      // grouping reads by its measured value. Presentation determinism, the
      // same law as the calendar computing its grid.
      const chronological = metric.groupBy.date !== undefined;
      entries.sort((a, b) =>
        chronological
          ? (a.order < b.order ? -1 : a.order > b.order ? 1 : 0)
          : b.value - a.value || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      for (const entry of entries.slice(0, MAX_STATS_GROUPS)) {
        stats.push({ label: `${metric.label} (${entry.key})`, value: entry.formatted });
      }
    } else {
      const computed = metricValue(metric, scoped);
      if (computed) stats.push({ label: metric.label, value: computed.formatted });
    }
  }
  return stats.length > 0 ? { type: 'stats', stats } : null;
}

/**
 * A directory the host can join against: the lookup's `from` source read once,
 * indexed by the value the column will match. Returns null when the directory
 * cannot be read, in which case the column degrades to its raw value instead of
 * dropping — an id the user can still trace beats a vanished column.
 */
function lookupIndex(
  column: ColumnSpec,
  resolver: SourceResolver,
): Map<string, Record<string, unknown>> | null {
  if (!column.lookup) return null;
  const payload = resolver.get(column.lookup.from);
  if (payload === undefined) return null;
  const selection = selectRecords(payload, undefined);
  if (!selection || selection.records.length === 0) return null;
  const index = new Map<string, Record<string, unknown>>();
  for (const record of selection.records) {
    const key = readPath(record, column.lookup.on);
    if (key === undefined || key === null || typeof key === 'object') continue;
    const mapKey = rawToString(key);
    if (!index.has(mapKey)) index.set(mapKey, record);
  }
  return index.size > 0 ? index : null;
}

function materializeTable(
  block: Record<string, unknown>,
  records: readonly Record<string, unknown>[],
  resolver: SourceResolver,
): Record<string, unknown> | null {
  const columns = asArray(block.columns)
    .map(parseColumn)
    .filter((column): column is ColumnSpec => column !== null)
    .slice(0, 12);
  if (columns.length === 0) return null;
  const selected = applySort(applyWhere(records, parseWhere(block.where)), parseSort(block.sort))
    .slice(0, parseLimit(block.limit) ?? MAX_TABLE_ROWS);
  if (selected.length === 0) return null;

  // A lookup column reads its display value from another source; the index is
  // built once per column and reused for every row.
  const lookups = new Map<ColumnSpec, Map<string, Record<string, unknown>> | null>();
  for (const column of columns) {
    if (column.lookup) lookups.set(column, lookupIndex(column, resolver));
  }

  // A column that resolves on no record (a field the source does not carry)
  // would render as a header over empty cells; it is removed, never filled.
  // Cells leave here as strings, or as shaped pill cells (booleans) that the
  // canonical layer passes straight through to the renderer.
  const cells = columns.map((column) => {
    const index = lookups.get(column) ?? null;
    return selected.map((record): CellResult => {
      if (index && column.lookup) {
        const key = readPath(record, column.fields[0] ?? []);
        const directory = key === undefined || key === null ? undefined : index.get(rawToString(key));
        if (directory) {
          const resolved = readPath(directory, column.lookup.field);
          if (resolved !== undefined && resolved !== null) {
            const formatted = formatCellAuto(resolved, column.format, column.lookup.field);
            if (typeof formatted === 'string') {
              if (formatted !== '') return formatted;
            } else if (formatted.text !== '') return formatted;
          }
        }
      }
      const parts = column.fields
        .map((field) => readPath(record, field))
        .filter((value) => value !== undefined && value !== null)
        .map((value, fieldIndex) => formatCellAuto(value, column.format, column.fields[fieldIndex] ?? column.fields[0] ?? []));
      // A shaped cell (a boolean pill) is whole — it never joins with another
      // field, so the first one wins and the rest are text only.
      const shaped = parts.find((part) => typeof part !== 'string');
      if (shaped) return shaped;
      return parts
        .filter((part): part is string => typeof part === 'string')
        .filter((value) => value !== '')
        .join(column.join);
    });
  });
  // A column that declares a link path turns each cell into a link to that
  // record's URL, copied from the record (never composed): an http(s) URL or
  // nothing. The cell keeps its text and any status tone.
  columns.forEach((column, columnIndex) => {
    if (!column.href) return;
    const columnCells = cells[columnIndex] ?? [];
    cells[columnIndex] = columnCells.map((cell, rowIndex) => {
      const href = safeExternalHref(readPath(selected[rowIndex] ?? {}, column.href!));
      if (!href) return cell;
      return typeof cell === 'string' ? { text: cell, href } : { ...cell, href };
    });
  });
  const kept = columns
    .map((column, index) => (cells[index]?.some((value) => (typeof value === 'string' ? value !== '' : value.text !== '')) ? { column, index } : null))
    .filter((entry): entry is { column: ColumnSpec; index: number } => entry !== null);
  if (kept.length === 0) return null;

  // DERIVED ALIGNMENT: the model rarely declares it, but a dashboard's money
  // and counts read right-aligned — so when nothing was declared, a column
  // whose every cell parses as a number aligns right on its own.
  const alignRaw = block.align;
  const align = Array.isArray(alignRaw)
    ? kept.map(({ index }) => {
        const declared: unknown = alignRaw[index];
        return declared === 'center' || declared === 'right' ? declared : 'left';
      })
    : kept.map(({ index }) => (cells[index]?.every(isNumericCell) && (cells[index]?.length ?? 0) > 0 ? 'right' as const : 'left' as const));

  // The drill's anchors resolve HERE, from the same selected records that built
  // the rows, in the same order — so anchors[i] always identifies rows[i]. The
  // model named the field; the host copies the value. A drill that cannot
  // resolve one anchor per row is dropped rather than emitted misaligned.
  const drill = parseTableDrill(block.drill, selected);
  const expand = isPlainObject(block.expand) ? parseTableExpand(block.expand) : null;
  return {
    type: 'table',
    // The bound source id rides the block so a drilled table can name the read
    // it came from when the row is clicked.
    source: typeof block.source === 'string' ? block.source : undefined,
    columns: kept.map(({ column }) => columnLabel(column)),
    rows: selected.map((_, rowIndex) => kept.map(({ index }) => cells[index]?.[rowIndex] ?? '')),
    ...(align ? { align } : {}),
    ...(isPlainObject(block.chart) ? { chart: block.chart } : {}),
    ...(drill ? { drill } : {}),
    // The wider read's argument delta rides the block too: the renderer only
    // names the source; the host re-reads the declaration itself, so the
    // affordance can never drift from what the page was composed with.
    ...(expand ? { expand } : {}),
    ...(typeof block.rowPrompt === 'string' ? { rowPrompt: block.rowPrompt } : {}),
    ...(typeof block.title === 'string' ? { title: block.title } : {}),
  };
}

/**
 * A bound table may declare a drill: which record field identifies a row and
 * which field the deeper page scopes to. The host resolves the per-row anchor
 * VALUES from the materialized records — the model never retypes them. Returns
 * null unless every row yields a non-empty anchor, so a partial drill never
 * reaches the renderer.
 */
function parseTableDrill(
  raw: unknown,
  records: readonly Record<string, unknown>[],
): { anchors: string[]; scope: string; title?: string } | null {
  if (!isPlainObject(raw)) return null;
  const scope = typeof raw.scope === 'string' && raw.scope.trim() ? raw.scope.trim() : null;
  if (!scope) return null;
  const anchorPath = parseFieldPath(raw.anchorField);
  if (!anchorPath) return null;
  const anchors = records.map((record) => {
    const value = readPath(record, anchorPath);
    return value === undefined || value === null ? '' : formatBoundValue(value, undefined);
  });
  if (anchors.some((value) => value === '')) return null;
  const drill: { anchors: string[]; scope: string; title?: string } = { anchors, scope };
  if (typeof raw.title === 'string' && raw.title.trim()) drill.title = raw.title.trim().slice(0, 120);
  return drill;
}

/**
 * A bound table may declare an expand: the same read with a wider argument
 * delta. Unlike the drill there is nothing to resolve per row — the host only
 * bounds what the model composed (flat primitive args, bounded label) and
 * passes it through. Returns null when the delta is empty, because a delta
 * that changes nothing derives the page the user is already looking at.
 */
function parseTableExpand(
  raw: Record<string, unknown>,
): { args: Record<string, string | number | boolean>; label?: string } | null {
  const args: Record<string, string | number | boolean> = {};
  if (isPlainObject(raw.args)) {
    for (const [name, value] of Object.entries(raw.args)) {
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') continue;
      if (name.length > 64) continue;
      args[name] = value;
    }
  }
  if (Object.keys(args).length === 0) return null;
  const expand: { args: Record<string, string | number | boolean>; label?: string } = { args };
  if (typeof raw.label === 'string' && raw.label.trim()) expand.label = raw.label.trim().slice(0, 80);
  return expand;
}

function materializeChart(
  block: Record<string, unknown>,
  records: readonly Record<string, unknown>[],
): Record<string, unknown> | null {
  const labelSpec: GroupSpec | null = parseGroupSpec(block.label);
  const valueSpec = parseChartValue(block.value ?? 'count');
  if (!labelSpec || !valueSpec) return null;
  const scoped = applyWhere(records, parseWhere(block.where));

  const groups = new Map<string, { order: string; count: number; total: number; numeric: number }>();
  for (const record of scoped) {
    const key = groupKeyOf(readPath(record, labelSpec.field), labelSpec);
    if (!key) continue;
    const group = groups.get(key.key) ?? { order: key.order, count: 0, total: 0, numeric: 0 };
    group.count += 1;
    if (valueSpec.op !== 'count') {
      const value = readPath(record, valueSpec.field);
      if (typeof value === 'number' && Number.isFinite(value)) {
        group.total += value;
        group.numeric += 1;
      }
    }
    groups.set(key.key, group);
  }

  // A sum or an average over a group that carried NO numeric values is not
  // zero — it is nothing. Zero would assert an empty volume the source never
  // stated, so the group is skipped exactly like a stats metric without values.
  const entries = [...groups.entries()]
    .filter(([, group]) => valueSpec.op === 'count' || group.numeric > 0)
    .map(([key, group]) => {
      const value = valueSpec.op === 'count'
        ? group.count
        : valueSpec.op === 'sum' ? group.total / valueSpec.scale
          : group.total / group.numeric / valueSpec.scale;
      return { key, order: group.order, value: Math.round(value * 1e6) / 1e6 };
    });
  if (entries.length === 0) return null;

  const kind = typeof block.kind === 'string' && BOUND_CHART_KINDS.has(block.kind) ? block.kind : 'bar';
  // An axis that IS time (a date bucket), a trend line and a waterfall read in
  // sequence; every other family reads by magnitude, largest first.
  const sequential = labelSpec.date !== undefined || SEQUENTIAL_KINDS.has(kind);
  entries.sort((a, b) =>
    sequential
      ? (a.order < b.order ? -1 : a.order > b.order ? 1 : 0)
      : b.value - a.value);
  // A timeline has every bucket between its ends. A day with no records holds
  // zero charges and zero revenue, so a count or a sum shows it as 0 instead of
  // joining its neighbours over it; an average of nothing stays absent.
  const timeline = labelSpec.date !== undefined && valueSpec.op !== 'avg'
    ? fillDateBuckets(entries, labelSpec.date)
    : entries;

  return {
    type: 'chart',
    kind,
    ...(typeof block.title === 'string' && block.title.trim() ? { title: block.title } : {}),
    ...(typeof block.unit === 'string' && block.unit.trim() ? { unit: block.unit } : {}),
    data: timeline.slice(0, MAX_CHART_GROUPS).map(({ key, value }) => ({ label: key, value })),
  };
}

/** The ISO bucket after `bucket` ('2026-11-30' -> '2026-12-01', '2026-12' -> '2027-01'). */
function nextDateBucket(bucket: string, unit: 'day' | 'month' | 'year'): string {
  if (unit === 'year') return String(Number(bucket) + 1);
  if (unit === 'month') {
    const [year, month] = bucket.split('-').map(Number);
    if (year === undefined || month === undefined) return bucket;
    return month === 12 ? `${year + 1}-01` : `${year}-${String(month + 1).padStart(2, '0')}`;
  }
  return new Date(Date.parse(`${bucket}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

/**
 * Chronological buckets with the empty ones between the first and the last
 * filled in as zero. A span too long to draw (more buckets than a chart holds)
 * keeps only the buckets that had records.
 */
function fillDateBuckets<T extends { key: string; order: string; value: number }>(
  entries: readonly T[],
  unit: 'day' | 'month' | 'year',
): readonly { key: string; order: string; value: number }[] {
  if (entries.length < 2) return entries;
  const byKey = new Map(entries.map((entry) => [entry.key, entry]));
  const first = entries[0];
  const last = entries[entries.length - 1];
  if (first === undefined || last === undefined) return entries;
  const filled: { key: string; order: string; value: number }[] = [];
  for (let bucket = first.key; bucket <= last.key; bucket = nextDateBucket(bucket, unit)) {
    if (filled.length >= MAX_CHART_GROUPS) return entries;
    filled.push(byKey.get(bucket) ?? { key: bucket, order: bucket, value: 0 });
  }
  return filled;
}

/**
 * The families a bound chart can draw: every one that reads one labelled
 * series (`data`). Families that need another shape (scatter points, heatmap
 * cells, sankey links, radar axes, stacked series) are composed inline.
 */
const BOUND_CHART_KINDS: ReadonlySet<string> = new Set([
  'bar', 'line', 'area', 'horizontalBar', 'pie', 'donut', 'funnel', 'waterfall', 'treemap', 'gauge',
]);
const SEQUENTIAL_KINDS: ReadonlySet<string> = new Set(['line', 'area', 'waterfall']);

function materializeKeyValue(
  block: Record<string, unknown>,
  records: readonly Record<string, unknown>[],
  resolver: SourceResolver,
): Record<string, unknown> | null {
  const fields = asArray(block.fields)
    .map(parseColumn)
    .filter((column): column is ColumnSpec => column !== null);
  if (fields.length === 0) return null;
  const where: WhereSpec | undefined = parseWhere(block.where);

  // One entity, addressed exactly: the object a `records` path names, the
  // source's root when it is a single object, or the first record a `where`
  // matches. Never "the first of a list" — that would present an entity the
  // model never chose.
  // A live filter addresses the entity too: picking a customer in a Select
  // shows that customer's attributes.
  const filters = parseFilters(block.filters);
  const chosen = where !== undefined || filters.length > 0;
  let record: Record<string, unknown> | undefined;
  const explicit = parseFieldPath(block.records);
  if (explicit) {
    const named = readPath(resolver.get(String(block.source).trim()), explicit);
    if (isPlainObject(named)) record = named;
    else if (Array.isArray(named)) {
      const matched = applyWhere(applyFilters(named.filter(isPlainObject), filters), where);
      record = chosen ? matched[0] : undefined;
    }
  } else if (records.length === 1) {
    record = records[0];
  } else if (chosen) {
    record = applyWhere(records, where)[0];
  }
  if (!record) return null;

  const entries: { key: string; value: string }[] = [];
  for (const field of fields) {
    const value = readPath(record, field.fields[0] ?? []);
    if (value === undefined || value === null) continue;
    const cell = formatCellAuto(value, field.format, field.fields[0] ?? []);
    entries.push({ key: columnLabel(field), value: typeof cell === 'string' ? cell : cell.text });
  }
  return entries.length > 0 ? { type: 'keyValue', entries } : null;
}

export function materializeBlock(
  block: Record<string, unknown>,
  resolver: SourceResolver,
): Record<string, unknown> | null {
  const binding = boundSourceId(block);
  if (!binding) return block;
  const bound = boundRecords(block, resolver);
  if (!bound) return null;
  // Live filters narrow the records before any projection, so every view of
  // one dataset (table, chart, KPIs) answers the same question.
  const records = applyFilters(bound, parseFilters(block.filters));
  if (records.length === 0) return null;
  switch (binding.type) {
    case 'table': return materializeTable(block, records, resolver);
    case 'stats': return materializeStats(block, records, resolver);
    case 'chart': return materializeChart(block, records);
    case 'keyValue': return materializeKeyValue(block, records, resolver);
  }
}