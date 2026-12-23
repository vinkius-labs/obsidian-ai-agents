/**
 * THE PROJECTION: the record a canonicalizer reads, and nothing more.
 *
 * Mirrors the Vinkius web app line for
 * line: `blockProps` strips the binder's own keys (weight, accessibility)
 * and the interaction props (select, pointPrompt, filters) from a component's
 * props; `canonicalInput` normalizes a computed Table's records into cells,
 * Gallery's bare URLs into image records and Stats' computed numbers into
 * formatted values — the same check the agent applied before delivery; and
 * `projectDomain` re-materializes a LIVE block (its source shipped with the
 * answer) from those records with the filters' current values, while an
 * inline Table or Chart narrows its own rows by the filters.
 */

import {
  applyFilters,
  formatBoundValue,
  materializeBlock,
  parseFilters,
  parseFormat,
  type FilterSpec,
  type SourceResolver,
} from '../binding';
import { textValue } from '../text';

/** Props the binder adds, and interaction props, that are not part of the primitive's vocabulary. */
const NON_BLOCK_KEYS = new Set(['weight', 'accessibility', 'select', 'pointPrompt', 'filters']);

export function blockProps(props: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const record: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(props)) {
    if (NON_BLOCK_KEYS.has(key) || typeof value === 'function') continue;
    record[key] = value;
  }
  return record;
}

/** The read of a record's field by dotted path ('a.b.c'); a numeric segment indexes an array. */
function readField(row: Record<string, unknown>, field: string): unknown {
  let node: unknown = row;
  for (const segment of field.split('.').filter((part) => part.trim() !== '')) {
    if (Array.isArray(node)) {
      const index = Number(segment);
      node = Number.isInteger(index) && index >= 0 && index < node.length ? node[index] : undefined;
    } else if (node !== null && typeof node === 'object') {
      node = (node as Record<string, unknown>)[segment];
    } else {
      return undefined;
    }
  }
  return node;
}


/** The field a column reads from a record row: `field`, `key`, else its label or its own text. */
function columnField(column: unknown): string {
  if (column !== null && typeof column === 'object' && !Array.isArray(column)) {
    const record = column as Record<string, unknown>;
    return textValue(record.field ?? record.key ?? record.label).trim();
  }
  return textValue(column).trim();
}

/** The spec a column declares, when it declares one at all. */
function columnSpec(column: unknown): { field: string; format: ReturnType<typeof parseFormat>; href: string } {
  const record = column !== null && typeof column === 'object' && !Array.isArray(column) ? column as Record<string, unknown> : null;
  return {
    field: columnField(column),
    format: record === null ? undefined : parseFormat(record.format),
    href: record === null ? '' : textValue(record.href).trim(),
  };
}

/**
 * Table rows computed by a function (where, sortBy...) are records; the
 * canonical table takes cell arrays. Each record becomes the cells of the
 * declared columns, or of its own keys when none are declared.
 */
function recordRowsAsCells(record: Record<string, unknown>, locale: string): Record<string, unknown> {
  const rows = record.rows;
  const format = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  if (!Array.isArray(rows) || !rows.some((row) => row !== null && typeof row === 'object')) return record;
  const list: unknown[] = rows;
  const declared = Array.isArray(record.columns) ? record.columns : [];
  const first = list.find((row) => row !== null && typeof row === 'object') ?? {};
  const columns = declared.length > 0
    ? declared
    : Object.keys(first)
      .filter((key) => {
        const value = (first as Record<string, unknown>)[key];
        return value === null || typeof value !== 'object';
      });
  const specs = columns.map((column) => columnSpec(column));
  const cellOf = (row: Record<string, unknown>, spec: { field: string; format: ReturnType<typeof parseFormat>; href: string }): unknown => {
    const raw = readField(row, spec.field);
    // A declared format wins (cents as money, an epoch as a date), the same law as a bound table.
    const value = spec.format !== undefined && raw !== undefined && raw !== null
      ? formatBoundValue(raw, spec.format)
      // A raw number reads in the reader's locale (64,000), as a number the agent formatted would.
      : typeof raw === 'number' && Number.isFinite(raw)
        ? format.format(raw)
        : raw === undefined || raw === null ? '' : raw;
    const link = spec.href === '' ? undefined : readField(row, spec.href);
    return typeof link === 'string' && /^https?:\/\//i.test(link) ? { value, href: link } : value;
  };
  return {
    ...record,
    // The header is the column's label as written: a spec object would be re-labelled from its field.
    columns: columns.map((column) => textValue(column !== null && typeof column === 'object' && !Array.isArray(column)
      ? ((column as Record<string, unknown>).label ?? (column as Record<string, unknown>).field ?? (column as Record<string, unknown>).key)
      : column).trim()),
    // A row whose declared fields match nothing (a connector-keyed record
    // under display columns; evidence 2026-12-22: eleven all-empty rows)
    // RIDES THROUGH as a record: the canonical layer owns the one fallback
    // law (materializeRow: case-insensitive match, then key order), so the
    // projection never duplicates it (evidence 2026-12-22: the second law
    // here was a workaround, DRY-broken, and weaker than D7).
    rows: list.map((row) => {
      if (row === null || typeof row !== 'object') return row;
      const cells = specs.map((spec) => cellOf(row as Record<string, unknown>, spec));
      return cells.every((cell) => cell === '') ? row : cells;
    }),
  };
}

/** Gallery images computed by pluck(...) are bare URLs; the canonical gallery takes image records. */
function urlsAsImages(record: Record<string, unknown>): Record<string, unknown> {
  const images = record.images;
  if (!Array.isArray(images)) return record;
  const list: unknown[] = images;
  return { ...record, images: list.map((image) => (typeof image === 'string' ? { url: image } : image)) };
}

/** A computed stat value (total(...)) is a number: it reads in the reader's locale. */
function localizedStats(record: Record<string, unknown>, locale: string): Record<string, unknown> {
  const key = Array.isArray(record.stats) ? 'stats' : Array.isArray(record.items) ? 'items' : '';
  if (key === '') return record;
  const source: unknown[] = Array.isArray(record[key]) ? record[key] as unknown[] : [];
  const format = (value: number): string => new Intl.NumberFormat(locale, { maximumFractionDigits: Number.isInteger(value) ? 0 : 2 }).format(value);
  return {
    ...record,
    [key]: source.map((stat) => {
      const item = isRecord(stat) ? stat : null;
      const value = item === null ? undefined : item.value;
      if (typeof value === 'number' && Number.isFinite(value)) return { ...item, value: format(value) };
      return stat;
    }),
  };
}

/** A plain, non-array object: the shape `record[key]` reads are. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The record in the shapes the canonicalizers read, once the binder resolved every dynamic value. */
export function canonicalInput(blockType: string, record: Record<string, unknown>, locale: string): Record<string, unknown> {
  if (blockType === 'table') return recordRowsAsCells(record, locale);
  if (blockType === 'gallery') return urlsAsImages(record);
  if (blockType === 'stats') return localizedStats(record, locale);
  return record;
}

function isEmptyList(value: unknown): boolean {
  return Array.isArray(value) && value.length === 0;
}

/** Inline table rows narrowed by filters naming a column header (case-insensitive). */
function filterInlineRows(record: Record<string, unknown>, filters: readonly FilterSpec[]): Record<string, unknown> {
  if (!Array.isArray(record.columns) || !Array.isArray(record.rows)) return record;
  const headers = record.columns.map((column) => textValue(column).trim().toLowerCase());
  const active = filters.flatMap((filter) => {
    const index = headers.indexOf(filter.field.join('.').trim().toLowerCase());
    return index >= 0 ? [{ index, filter: { ...filter, field: [String(index)] } }] : [];
  });
  if (active.length === 0) return record;
  const asRecords = record.rows.map((row) => (Array.isArray(row)
    ? Object.fromEntries(row.map((cell, index) => [String(index), cell !== null && typeof cell === 'object'
      ? ((cell as { value?: unknown; text?: unknown }).value ?? (cell as { text?: unknown }).text)
      : cell]))
    : {}));
  const kept = new Set(applyFilters(asRecords, active.map((entry) => entry.filter)));
  return { ...record, rows: record.rows.filter((_, index) => kept.has(asRecords[index] ?? {})) };
}

/** Inline chart entries narrowed by a filter on `label`. */
function filterInlineChart(record: Record<string, unknown>, filters: readonly FilterSpec[]): Record<string, unknown> {
  const onLabel = filters.filter((filter) => filter.field.join('.') === 'label');
  if (onLabel.length === 0 || !Array.isArray(record.data)) return record;
  const entries = record.data.filter((entry): entry is Record<string, unknown> => entry !== null && typeof entry === 'object');
  return { ...record, data: applyFilters(entries, onLabel) };
}

export interface BlockProjection {
  /** The record for the canonicalizer (or the input itself when nothing narrowed it). */
  readonly record: Record<string, unknown>;
  /** True when the filters left nothing: the host draws the empty state, never a half-built block. */
  readonly empty: boolean;
}

/**
 * The record the canonicalizer receives. A LIVE component (its source shipped
 * with the answer) is re-projected here from those records with the filters'
 * current values, by the same code the host runs; an inline Table or Chart
 * narrows its own rows; anything else passes through as delivered.
 */
export function projectDomain(
  blockType: string,
  record: Record<string, unknown>,
  filters: unknown,
  sources: Readonly<Record<string, readonly Record<string, unknown>[]>>,
): BlockProjection {
  const source = typeof record.source === 'string' ? record.source : '';
  if (source !== '' && source in sources) {
    const resolver: SourceResolver = { get: (id) => sources[id] };
    const materialized = materializeBlock({ ...record, type: blockType, filters }, resolver);
    return materialized === null ? { record, empty: true } : { record: materialized, empty: false };
  }
  const active = parseFilters(filters);
  // Rows or chart data a function computed to nothing (where(...) after a filter) is a filtered-out view.
  if (active.length === 0) {
    return { record, empty: (blockType === 'table' && isEmptyList(record.rows)) || (blockType === 'chart' && isEmptyList(record.data)) };
  }
  const narrowed = blockType === 'table'
    ? filterInlineRows(record, active)
    : blockType === 'chart'
      ? filterInlineChart(record, active)
      : record;
  const empty = (Array.isArray(narrowed.rows) && narrowed.rows.length === 0)
    || (Array.isArray(narrowed.data) && narrowed.data.length === 0);
  return { record: narrowed, empty };
}