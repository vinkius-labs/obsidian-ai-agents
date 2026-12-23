/** Ported from the Vinkius web app (logic identical). */

import { isPlainObject, str } from './helpers';

interface KeyValueEntry {
  key: string;
  value: string;
}

export interface KeyValueBlock {
  type: 'keyValue';
  entries: KeyValueEntry[];
}

function coerceEntry(raw: unknown): KeyValueEntry | null {
  if (!isPlainObject(raw)) return null;
  const key = str(raw.key ?? raw.label ?? raw.name);
  const value = str(raw.value ?? raw.text);
  if (!key && !value) return null;
  return { key, value };
}

export function canonicalKeyValueBlock(record: Record<string, unknown>): KeyValueBlock | null {
  const source = record.entries ?? record.pairs ?? record.items;
  let entries: KeyValueEntry[];
  if (Array.isArray(source)) {
    entries = source.map(coerceEntry).filter((e): e is KeyValueEntry => e !== null);
  } else if (isPlainObject(record.data)) {
    entries = Object.entries(record.data).flatMap(([key, value]) => {
      const v = str(value);
      return v ? [{ key, value: v }] : [];
    });
  } else {
    entries = [];
  }
  return entries.length > 0 ? { type: 'keyValue', entries: entries.slice(0, 100) } : null;
}