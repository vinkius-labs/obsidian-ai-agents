/** Ported from the Vinkius web app (logic identical). */

import { safeExternalHref } from './safe-url';
import { asArray, isPlainObject, text } from './helpers';

interface ReferenceItem {
  title: string;
  url?: string;
  publisher?: string;
  date?: string;
  locator?: string;
}

export interface ReferencesBlock {
  type: 'references';
  items: ReferenceItem[];
}

function coerceItem(raw: unknown): ReferenceItem | null {
  if (!isPlainObject(raw)) return null;
  const title = text(raw.title ?? raw.label ?? raw.name, 500);
  if (!title) return null;
  const url = safeExternalHref(raw.url ?? raw.href ?? raw.uri);
  const publisher = text(raw.publisher ?? raw.source, 300);
  const date = text(raw.date ?? raw.publishedAt, 100);
  const locator = text(raw.locator ?? raw.section ?? raw.page, 200);
  return {
    title,
    ...(url ? { url } : {}),
    ...(publisher ? { publisher } : {}),
    ...(date ? { date } : {}),
    ...(locator ? { locator } : {}),
  };
}

export function canonicalReferencesBlock(record: Record<string, unknown>): ReferencesBlock | null {
  const items = asArray(record.items ?? record.references ?? record.sources)
    .map(coerceItem)
    .filter((item): item is ReferenceItem => item !== null)
    .slice(0, 50);
  return items.length > 0 ? { type: 'references', items } : null;
}