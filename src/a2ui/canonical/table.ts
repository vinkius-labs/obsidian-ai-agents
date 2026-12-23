/** Ported from the Vinkius web app (logic identical). */

import { safeExternalHref } from './safe-url';
import { asArray, humanize, isPlainObject, str } from './helpers';
import { coerceStat, type Stat } from './stat';

export type PanelCell = {
  kind: 'text';
  text: string;
  strong?: boolean;
  /** An http(s) link the cell opens; a row that carries one becomes clickable. */
  href?: string;
  /** A Lucide icon drawn before the text. */
  icon?: string;
  /** An http(s) image (logo, avatar) drawn before the text. */
  image?: string;
  /**
   * A status pill. Present either because the composer declared it or because
   * the text matched the closed status vocabulary — `succeeded` renders as a
   * green pill everywhere, never as a bare word the user has to interpret.
   */
  tone?: PanelTone;
} | {
  kind: 'stat';
  stat: Stat;
};

export type PanelTone = 'ok' | 'info' | 'warn' | 'bad' | 'mute';

const PANEL_TONES: ReadonlySet<string> = new Set(['ok', 'info', 'warn', 'bad', 'mute']);

/**
 * THE CLOSED STATUS VOCABULARY — the exact words that render as tone pills.
 * Closed on purpose: a value the map does not know stays plain text, so the
 * pill can never lie about a state it was not taught. Keys are normalized
 * (lowercase, spaces/hyphens to underscores), so "Past Due" matches too.
 */
const CELL_TONES: ReadonlyMap<string, PanelTone> = new Map([
  // ok — the healthy states
  ['succeeded', 'ok'], ['succeed', 'ok'], ['paid', 'ok'], ['active', 'ok'], ['complete', 'ok'],
  ['completed', 'ok'], ['healthy', 'ok'], ['valid', 'ok'], ['settled', 'ok'], ['approved', 'ok'],
  ['delivered', 'ok'], ['available', 'ok'], ['verified', 'ok'], ['enabled', 'ok'], ['online', 'ok'],
  ['renewed', 'ok'],
  // info — moving, not yet done
  ['trialing', 'info'], ['processing', 'info'], ['sent', 'info'], ['scheduled', 'info'],
  ['in_progress', 'info'], ['running', 'info'], ['shipping', 'info'],
  // warn — owed, waiting, about to bite
  ['open', 'warn'], ['pending', 'warn'], ['unpaid', 'warn'], ['due', 'warn'], ['warning', 'warn'],
  ['expiring', 'warn'], ['requires_action', 'warn'], ['incomplete', 'warn'], ['past_due', 'warn'],
  // bad — broken, refused, contested
  ['failed', 'bad'], ['overdue', 'bad'], ['declined', 'bad'], ['disputed', 'bad'], ['error', 'bad'],
  ['requires_payment_method', 'bad'], ['suspended', 'bad'], ['fraudulent', 'bad'],
  // mute — finished or never was
  ['canceled', 'mute'], ['cancelled', 'mute'], ['void', 'mute'], ['voided', 'mute'],
  ['draft', 'mute'], ['archived', 'mute'], ['expired', 'mute'], ['disabled', 'mute'],
  ['offline', 'mute'], ['inactive', 'mute'], ['refunded', 'mute'],
]);

/** The tone a status word renders with, or undefined when it is not a status. */
export function cellToneOf(text: string): PanelTone | undefined {
  const key = text.trim().toLowerCase().replace(/[\s-]+/g, '_');
  return CELL_TONES.get(key);
}

function parseTone(value: unknown): PanelTone | undefined {
  return typeof value === 'string' && PANEL_TONES.has(value) ? value as PanelTone : undefined;
}

export type PanelAlign = 'left' | 'center' | 'right';

/**
 * A drilled table's navigation contract (§5.9): each row is an entrance into a
 * deeper page. The model composes which field identifies a row and which field
 * the child page binds to; the host resolves the actual per-row values when it
 * materializes, so `anchors` is aligned with `rows` by construction.
 */
export interface TableDrillSpec {
  /** Per-row value of `anchorField`, host-resolved at materialize time. */
  anchors: string[];
  /** The record field the child page scopes to (e.g. 'customer_id'). */
  scope: string;
  /** Child page title template; the host substitutes the clicked value. */
  title?: string;
}

/**
 * The "see more" of a bound table (§5.9 rule 3, the lazy-materialization
 * engine): the same read, wider. The model composes ONLY the argument delta
 * (a page size, a cursor, an offset) and the affordance label; the host
 * derives the whole child page from the parent table's own spec — no LLM, no
 * re-typed columns, no second compile. The args merge onto the source's
 * declared arguments, so an expand re-clicked is the same route, not a new
 * one.
 */
export type TableExpandArgs = Record<string, string | number | boolean>;

export interface TableExpandSpec {
  /** The affordance label; defaults to an i18n string at render time. */
  label?: string;
  /** Arguments merged onto the source's args for the wider read. */
  args: TableExpandArgs;
}

export interface TableBlock {
  type: 'table';
  /** The panel header's title — the table names its own dataset. */
  title?: string;
  columns: string[];
  rows: PanelCell[][];
  align?: PanelAlign[];
  chart?: TableChartSpec;
  /** The source a bound table read from — names the drill's anchor source. */
  sourceId?: string;
  /** Present when the table was bound and drilled — every row is clickable. */
  drill?: TableDrillSpec;
  /** Present when the table was bound and capped — a wider page is one click away. */
  expand?: TableExpandSpec;
  /**
   * A follow-up the agent receives when the user clicks a row: a template whose
   * `{Column}` placeholders take that row's values ("Show the invoices of
   * {Customer}"). A row with a link opens the link instead.
   */
  rowPrompt?: string;
}

/** Row ceiling shared by the canonicalizer and the bound-block materializer. */
export const MAX_ROWS = 200;
const MAX_COLS = 12;

/**
 * One table column header. The inline form is a plain string; the binding
 * form is `{ field | fields, label? }` — a table the composer filled with
 * values beside its binding still speaks the binding's column vocabulary, and
 * its headers must derive from the field paths (humanized) instead of
 * collapsing into EMPTY headers over filled cells.
 */
function coerceColumn(value: unknown): string {
  if (isPlainObject(value)) {
    if (typeof value.label === 'string' && value.label.trim()) return value.label.trim().slice(0, 80);
    if (typeof value.field === 'string' && value.field.trim()) {
      const segments = value.field.split('.').filter((segment) => segment.trim());
      const last = segments[segments.length - 1];
      if (last) return humanize(last);
    }
    if (Array.isArray(value.fields)) {
      const labels = value.fields
        .filter((entry): entry is string => typeof entry === 'string' && entry.trim() !== '')
        .map((entry) => humanize(entry.split('.').filter((segment) => segment.trim()).pop() ?? ''));
      if (labels.length > 0) return labels.join(' ').slice(0, 80);
    }
  }
  return str(value);
}

export function coerceCell(raw: unknown): PanelCell {
  if (isPlainObject(raw)) {
    if (raw.stat !== undefined) {
      const stat = coerceStat(raw.stat);
      if (stat) return { kind: 'stat', stat };
    }
    const text = str(raw.text ?? raw.value);
    // An explicit tone wins; otherwise a status word tones itself.
    const tone = parseTone(raw.tone) ?? cellToneOf(text);
    const href = safeExternalHref(raw.href ?? raw.url ?? raw.link);
    const icon = str(raw.icon).slice(0, 48);
    const image = safeExternalHref(raw.image);
    if (href || icon || image) {
      return {
        kind: 'text',
        // A link with no text reads as its host, never as an empty cell.
        text: text || (href ? hostLabel(href) : ''),
        ...(raw.strong === true ? { strong: true } : {}),
        ...(tone ? { tone } : {}),
        ...(href ? { href } : {}),
        ...(icon ? { icon } : {}),
        ...(image ? { image } : {}),
      };
    }
    if (raw.text === undefined && raw.value !== undefined && !tone) {
      // The bare `{ value }` object stays the bold stat cell it always was —
      // a number the table emphasizes — unless it is a status word (pill).
      const stat = coerceStat(raw);
      if (stat) return { kind: 'stat', stat };
    }
    return { kind: 'text', text, ...(raw.strong === true ? { strong: true } : {}), ...(tone ? { tone } : {}) };
  }
  const text = str(raw);
  // A bare URL cell is a link that reads as its host, not a wall of characters.
  const href = /^https?:\/\/\S+$/i.test(text) ? safeExternalHref(text) : undefined;
  if (href) return { kind: 'text', text: hostLabel(href), href };
  const tone = cellToneOf(text);
  return { kind: 'text', text, ...(tone ? { tone } : {}) };
}

function hostLabel(href: string): string {
  const host = new URL(href).hostname;
  return host.replace(/^www\./, '');
}

/**
 * A table may declare a chart derived from ITS OWN rows — the model names which
 * column is the x-axis and which are the numeric series, and the host builds
 * the chart from the table data. This keeps a single source of truth (no
 * duplicated numbers that could drift), lets the model make the semantic call
 * (which column means what) that the host cannot infer without bias, and
 * degrades safely: if the spec is missing or references nothing numeric, no
 * chart is produced and only the table renders.
 */
export interface TableChartSpec {
  /** Column name or 0-based index for the category axis. */
  x?: string | number;
  /** Column names or indices to plot as series. */
  series?: Array<string | number>;
  kind?: 'line' | 'bar';
}

export function coerceTableChartSpec(raw: unknown): TableChartSpec | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const record = raw as Record<string, unknown>;
  const x = typeof record.x === 'string' || typeof record.x === 'number' ? record.x : undefined;
  const series = Array.isArray(record.series)
    ? record.series.filter((s): s is string | number => typeof s === 'string' || typeof s === 'number')
    : undefined;
  const kind = record.kind === 'bar' ? 'bar' : record.kind === 'line' ? 'line' : undefined;
  if (x === undefined && (!series || series.length === 0)) return undefined;
  return { ...(x !== undefined ? { x } : {}), ...(series ? { series } : {}), ...(kind ? { kind } : {}) };
}

/**
 * A drill spec only survives when it can actually navigate: it needs a scope
 * and one anchor value per row. Extra/missing anchors are fatal rather than
 * silently misaligned — a half-drilled table would navigate the user to the
 * wrong item, which is worse than no navigation at all.
 */
export function coerceTableDrillSpec(raw: unknown, rowCount: number): TableDrillSpec | undefined {
  if (!isPlainObject(raw)) return undefined;
  const scope = typeof raw.scope === 'string' && raw.scope.trim() ? raw.scope.trim() : undefined;
  if (!scope) return undefined;
  const anchors = Array.isArray(raw.anchors)
    ? raw.anchors.map((value) => (typeof value === 'string' || typeof value === 'number' ? String(value) : ''))
    : [];
  if (anchors.length !== rowCount || anchors.some((value) => value === '')) return undefined;
  return {
    anchors,
    scope,
    ...(typeof raw.title === 'string' && raw.title.trim() ? { title: raw.title.trim().slice(0, 120) } : {}),
  };
}

/**
 * An expand only survives when it can actually widen the read: it needs at
 * least one argument (a page size, a cursor) to merge onto the source. An
 * empty delta would derive the same page the user is already on.
 */
export function coerceTableExpandSpec(raw: unknown): TableExpandSpec | undefined {
  if (!isPlainObject(raw)) return undefined;
  const args: TableExpandArgs = {};
  if (isPlainObject(raw.args)) {
    for (const [name, value] of Object.entries(raw.args)) {
      if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') continue;
      if (name.length > 64) continue;
      args[name] = value;
    }
  }
  if (Object.keys(args).length === 0) return undefined;
  return {
    args,
    ...(typeof raw.label === 'string' && raw.label.trim() ? { label: raw.label.trim().slice(0, 80) } : {}),
  };
}

/** The keys a row object carries when it is a single-cell descriptor (the
 * `coerceCell` shape: `{ text }`, `{ value }`, `{ stat }`…) rather than a
 * row record. */
const CELL_DESCRIPTOR_KEYS = ['stat', 'text', 'value', 'href', 'url', 'link', 'icon', 'image'];

/**
 * A row the model sends as a RECORD — one object per data row, keyed by the
 * column names (the natural model shape for a named-column table:
 * `{ Hora: "13h", Lisboa: 15.5, … }`) — is materialized into cells in the
 * DECLARED column order, so a table with named columns accepts either
 * array rows or record rows. Evidence for the fix: the live 2026-12-22
 * session rendered 5 all-empty rows because a record row was wrapped as a
 * one-cell row and `coerceCell` read its absent `.text`/`.value`.
 * Rules: a record that names none of the declared columns falls back to
 * its own key order (the model's column order); a record with any
 * descriptor key stays the single-cell row it always was; array and
 * scalar rows are untouched.
 */
function materializeRow(rawRow: unknown, cols: string[]): unknown[] {
  if (Array.isArray(rawRow)) return rawRow.slice(0, MAX_COLS);
  if (!isPlainObject(rawRow)) return [rawRow];
  if (CELL_DESCRIPTOR_KEYS.some((key) => key in rawRow)) return [rawRow];
  const record = rawRow as Record<string, unknown>;
  if (cols.length === 0) return Object.values(record).slice(0, MAX_COLS);
  const byName = new Map(Object.keys(record).map((key) => [key.toLowerCase(), key]));
  const mapped = cols.map((col) => {
    if (col in record) return record[col];
    const hit = byName.get(col.toLowerCase());
    return hit !== undefined ? record[hit] : undefined;
  });
  if (mapped.every((cell) => cell === undefined)) {
    // Key-order fallback: the record's own column order, padded to the
    // declared width so every row stays the uniform `PanelCell[]` the
    // renderer and CSV/sort/filter consumers expect.
    const values: unknown[] = Object.values(record).slice(0, cols.length);
    while (values.length < cols.length) values.push('');
    return values;
  }
  return mapped;
}

/** Canonical `table` block: bounded grid with normalized cells and chart spec. */
export function canonicalTableBlock(record: Record<string, unknown>): TableBlock | null {
  // The model may nest the table payload under a `table` key; fall back to it.
  const source: Record<string, unknown> = isPlainObject(record.table) ? record.table : record;
  const cols = asArray(source.columns).slice(0, MAX_COLS).map(coerceColumn);
  const rawRows = asArray(source.rows).slice(0, MAX_ROWS);
  const rows = rawRows.map((row) => materializeRow(row, cols)).map((cells) => cells.map(coerceCell));
  if (cols.length === 0 && rows.length === 0) return null;
  const align = Array.isArray(source.align)
    ? source.align.slice(0, MAX_COLS).map((a): PanelAlign => (a === 'center' || a === 'right' ? a : 'left'))
    : undefined;
  const chart = coerceTableChartSpec(source.chart);
  const title = str(source.title).slice(0, 120);
  const rowPrompt = str(source.rowPrompt).slice(0, 300);
  return {
    type: 'table',
    ...(title ? { title } : {}),
    ...(rowPrompt ? { rowPrompt } : {}),
    columns: cols,
    rows,
    ...(align ? { align } : {}),
    ...(chart ? { chart } : {}),
    ...(typeof source.source === 'string' && source.source.trim()
      ? { sourceId: source.source.trim().slice(0, 100) }
      : {}),
    ...(rows.length > 0 ? { drill: coerceTableDrillSpec(source.drill, rows.length) } : {}),
    ...(isPlainObject(source.expand) ? { expand: coerceTableExpandSpec(source.expand) } : {}),
  };
}