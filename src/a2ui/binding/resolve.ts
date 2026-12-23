/**
 * SOURCE RESOLUTION — the deterministic bridge between a bound canvas block and
 * the recorded payload it names. Ported from
 * the Vinkius web app (logic identical).
 *
 * A binding references a source by the id the run already shows the model (the
 * `source_id` beside a claim, named again by its data digest). Resolution is
 * dictionary access, never classification: the id either names a payload the
 * run recorded, or the binding is unresolvable and the block is left for the
 * delivery boundary to drop. Nothing here infers, repairs, or substitutes.
 */

import { isPlainObject } from '../canonical/helpers';
import { parseTimestamp, rawToString } from './format';
import {
  type FieldPath,
  type FilterSpec,
  type FilterValue,
  type GroupSpec,
  type SortSpec,
  type WhereSpec,
} from './types';

/**
 * How deep into a payload record arrays are SOUGHT (auto-detection and the
 * digest share this one bound). Explicit `records` paths are unbounded — this
 * caps only DISCOVERY, so a deeply nested `result.data.records.items` is still
 * found while a giant tree is walked once, not exponentially.
 */
export const MAX_RECORD_SCAN_DEPTH = 6;

/** Dictionary access to the payloads the run recorded, by source id. */
export interface SourceResolver {
  get(sourceId: string): unknown;
}

/** Walk a dotted path; numeric segments index arrays. Returns undefined on a dead end. */
export function readPath(root: unknown, path: FieldPath): unknown {
  let current = root;
  for (const segment of path) {
    if (Array.isArray(current)) {
      const index = Number(segment);
      if (!Number.isInteger(index) || index < 0 || index >= current.length) return undefined;
      current = current[index];
      continue;
    }
    if (!isPlainObject(current)) return undefined;
    const next = current[segment];
    if (next === undefined) return undefined;
    current = next;
  }
  return current;
}

export interface RecordSelection {
  /** The records the binding addresses, in source order. */
  readonly records: readonly Record<string, unknown>[];
  /** The path the records were found at, for disclosure in the digest's terms. */
  readonly path: string;
}

const MAX_SCAN_DEPTH = MAX_RECORD_SCAN_DEPTH;
const MIN_OBJECT_SHARE = 0.5;

function objectShare(list: readonly unknown[]): number {
  const sample = list.slice(0, 20);
  if (sample.length === 0) return 0;
  const objects = sample.filter(isPlainObject).length;
  return objects / sample.length;
}

function collectArrayCandidates(
  value: unknown,
  path: readonly string[],
  depth: number,
  found: { path: string; list: readonly unknown[] }[],
): void {
  if (found.length >= 6) return;
  if (Array.isArray(value)) {
    if (value.length > 0 && objectShare(value) >= MIN_OBJECT_SHARE) {
      found.push({ path: path.join('.'), list: value });
    }
    // Arrays of arrays are not records; do not descend into items.
    return;
  }
  if (!isPlainObject(value) || depth >= MAX_SCAN_DEPTH) return;
  for (const [key, child] of Object.entries(value)) {
    collectArrayCandidates(child, [...path, key], depth + 1, found);
  }
}

/**
 * Locate the records a binding addresses.
 *
 * The model's explicit `records` path wins when it names an array. Without one,
 * the largest array of objects in the payload is the record set — the shape
 * every list-shaped connector result shares — and a payload that is a single
 * plain object with no arrays is one record (the entity the call returned).
 * Deterministic data plumbing: candidates are ranked by length only.
 */
export function selectRecords(
  payload: unknown,
  explicitPath?: FieldPath,
): RecordSelection | null {
  if (explicitPath) {
    const named = readPath(payload, explicitPath);
    if (Array.isArray(named)) {
      const records = named.filter(isPlainObject);
      return { records, path: explicitPath.join('.') };
    }
  }
  const found: { path: string; list: readonly unknown[] }[] = [];
  collectArrayCandidates(payload, [], 0, found);
  if (found.length > 0) {
    const largest = found.reduce((best, candidate) =>
      candidate.list.length > best.list.length ? candidate : best);
    return { records: largest.list.filter(isPlainObject), path: largest.path };
  }
  if (isPlainObject(payload)) return { records: [payload], path: '(root)' };
  return null;
}

function matchesWhere(record: Record<string, unknown>, where: WhereSpec): boolean {
  const value = readPath(record, where.field);
  if (where.is !== undefined) return value === where.is;
  return where.in!.includes(value as string | number | boolean);
}

export function applyWhere(
  records: readonly Record<string, unknown>[],
  where: WhereSpec | undefined,
): readonly Record<string, unknown>[] {
  if (!where) return records;
  return records.filter((record) => matchesWhere(record, where));
}

function sameScalar(raw: unknown, expected: string | number | boolean): boolean {
  if (typeof expected === 'number') {
    const numeric = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : Number.NaN;
    return numeric === expected;
  }
  if (typeof expected === 'boolean') return raw === expected || rawToString(raw).toLowerCase() === String(expected);
  return rawToString(raw).trim().toLowerCase() === expected.trim().toLowerCase();
}

function matchesValue(raw: unknown, match: FilterValue): boolean {
  switch (match.kind) {
    case 'equals': return sameScalar(raw, match.value);
    case 'in': return match.values.some((value) => sameScalar(raw, value));
    case 'range': {
      const numeric = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : Number.NaN;
      return Number.isFinite(numeric) && numeric >= match.low && numeric <= match.high;
    }
    case 'dates': {
      const instant = parseTimestamp(raw);
      if (instant === null) return false;
      return (match.from === null || instant >= match.from) && (match.to === null || instant <= match.to);
    }
  }
}

/**
 * Records that pass every live filter. A field holding a list (tags, labels)
 * passes when any of its entries matches, the way a user reads "tagged X".
 */
export function applyFilters(
  records: readonly Record<string, unknown>[],
  filters: readonly FilterSpec[],
): readonly Record<string, unknown>[] {
  if (filters.length === 0) return records;
  return records.filter((record) => filters.every((filter) => {
    const raw = readPath(record, filter.field);
    return Array.isArray(raw) ? raw.some((entry) => matchesValue(entry, filter.match)) : matchesValue(raw, filter.match);
  }));
}

function compareValues(a: unknown, b: unknown): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  const sa = a === null || a === undefined ? '' : rawToString(a);
  const sb = b === null || b === undefined ? '' : rawToString(b);
  return sa < sb ? -1 : sa > sb ? 1 : 0;
}

export function applySort(
  records: readonly Record<string, unknown>[],
  sort: SortSpec | undefined,
): readonly Record<string, unknown>[] {
  if (!sort) return records;
  const indexed = records.map((record, index) => ({ record, index, key: readPath(record, sort.field) }));
  indexed.sort((a, b) => {
    const ordered = compareValues(a.key, b.key);
    if (ordered !== 0) return sort.order === 'desc' ? -ordered : ordered;
    return a.index - b.index;
  });
  return indexed.map((entry) => entry.record);
}

export interface GroupKey {
  /** The dictionary key, and the display label ('2026-03' for a month bucket). */
  readonly key: string;
  /**
   * The chronological ordering key for date buckets; the raw string otherwise.
   * ISO-shaped buckets sort correctly as plain strings.
   */
  readonly order: string;
}

/** The group one record belongs to, or null when it carries no groupable value. */
export function groupKeyOf(raw: unknown, spec: GroupSpec): GroupKey | null {
  if (spec.date) {
    const instant = parseTimestamp(raw);
    if (instant === null) return null;
    const iso = new Date(instant).toISOString();
    const bucket = spec.date === 'day' ? iso.slice(0, 10)
      : spec.date === 'month' ? iso.slice(0, 7)
        : iso.slice(0, 4);
    return { key: bucket, order: bucket };
  }
  const key = rawToString(raw);
  if (!key) return null;
  return { key, order: key };
}