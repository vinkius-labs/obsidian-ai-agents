/** Ported from the Vinkius web app (logic identical). */

export interface Stat {
  label: string;
  value: string;
  hint?: string;
  trend?: 'up' | 'down' | 'flat';
  icon?: string;
}

export function coerceStat(entry: unknown): Stat | null {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const record = entry as Record<string, unknown>;
  const label = typeof record.label === 'string' ? record.label : '';
  const value = typeof record.value === 'string'
    ? record.value
    : typeof record.value === 'number'
      ? String(record.value)
      : '';
  if (!value) return null;
  const trend = record.trend === 'up' || record.trend === 'down' || record.trend === 'flat'
    ? record.trend
    : undefined;
  return {
    label,
    value,
    ...(typeof record.hint === 'string' ? { hint: record.hint } : {}),
    ...(trend ? { trend } : {}),
    ...(typeof record.icon === 'string' && record.icon.trim() ? { icon: record.icon } : {}),
  };
}