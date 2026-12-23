/**
 * Shared coercion helpers of the canonicalizers. Ported from
 * the Vinkius web app (logic identical).
 */

export const MAX_TEXT = 6000;

export function str(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return '';
}

export function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return '';
  if (Number.isInteger(value)) return String(value);
  return String(Math.round(value * 100) / 100);
}

export function text(value: unknown, max = MAX_TEXT): string {
  return str(value).slice(0, max);
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

export type CanvasTone = 'default' | 'accent' | 'success' | 'warning' | 'danger';

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function num(record: Record<string, unknown>, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const raw = record[key];
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
    if (typeof raw === 'string' && raw.trim() && Number.isFinite(Number(raw))) return Number(raw);
  }
  return undefined;
}

export function pick(record: Record<string, unknown>, ...keys: string[]): string {
  for (const key of keys) {
    const value = str(record[key]);
    if (value) return value;
  }
  return '';
}

export function humanize(key: string): string {
  const words = key
    .replace(/[_-]+/g, ' ')
    .replace(/([a-zà-ÿ0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .trim();
  if (!words) return key;
  return words
    .split(/\s+/)
    .map((word) => (word[0] ?? '').toUpperCase() + word.slice(1))
    .join(' ');
}