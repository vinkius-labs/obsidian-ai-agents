/** Ported from the Vinkius web app (logic identical). */

import { asArray, isPlainObject, num, str } from './helpers';

export interface ProgressItem {
  label: string;
  percent: number;
  valueText?: string;
  tone?: 'default' | 'accent' | 'warning' | 'danger';
}

export interface ProgressBlock {
  type: 'progress';
  items: ProgressItem[];
}

function coerceTone(raw: unknown): ProgressItem['tone'] {
  const value = str(raw).toLowerCase();
  if (value === 'accent' || value === 'warning' || value === 'danger') return value;
  return 'default';
}

function resolvePercent(record: Record<string, unknown>): number | undefined {
  const explicit = num(record, 'percent', 'percentage', 'progress');
  if (explicit !== undefined) return Math.max(0, Math.min(100, explicit));
  const value = num(record, 'value', 'current');
  const max = num(record, 'max', 'total');
  if (value !== undefined && max !== undefined && max > 0) {
    return Math.max(0, Math.min(100, (value / max) * 100));
  }
  return undefined;
}

function coerceItem(raw: unknown): ProgressItem | null {
  if (!isPlainObject(raw)) return null;
  const percent = resolvePercent(raw);
  if (percent === undefined) return null;
  const label = str(raw.label ?? raw.title ?? raw.name);
  const valueText = str(raw.valueText ?? raw.text ?? raw.hint);
  return {
    label,
    percent,
    tone: coerceTone(raw.tone),
    ...(valueText ? { valueText } : {}),
  };
}

export function canonicalProgressBlock(record: Record<string, unknown>): ProgressBlock | null {
  const items = asArray(record.items ?? record.bars ?? record.progress)
    .map(coerceItem)
    .filter((i): i is ProgressItem => i !== null)
    .slice(0, 60);
  return items.length > 0 ? { type: 'progress', items } : null;
}