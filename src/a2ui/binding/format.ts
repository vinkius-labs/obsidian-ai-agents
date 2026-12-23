/**
 * Display formatting for bound values — the ONE implementation shared by every
 * bound primitive. Ported from the Vinkius web app
 * (logic identical).
 *
 * Formats never change what was recorded: they render a raw payload value
 * (unix timestamp, minor currency units, high-precision float) into the readable
 * form the user asked to see. A value without a format is shown exactly as the
 * source carries it.
 *
 * Determinism is the contract: no host locale, no system timezone. Dates render
 * in UTC and numbers through an explicitly pinned formatter, so the delivered
 * canvas is byte-stable across machines.
 */

import type { FormatSpec } from './types';
import { MAX_TEXT } from '../canonical/helpers';

/**
 * A bound cell's ceiling: the platform's ONE free-text bound (MAX_TEXT), not a
 * binding-local number — a long payload string shown in a table cell is data
 * the user asked to see, and a tighter local cap would silently cut it.
 */
const MAX_CELL_CHARS = MAX_TEXT;

/**
 * The instant a raw value names, in milliseconds — a unix timestamp in seconds
 * or milliseconds (distinguished by magnitude: every real ms timestamp since
 * 1973 exceeds 1e11, and a seconds timestamp above that would be year 5138),
 * or a parseable date string. Null when the value is not a moment at all.
 */
export function parseTimestamp(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw > 1e11 ? raw : raw * 1000;
  }
  if (typeof raw === 'string' && raw.trim() !== '') {
    const parsed = Date.parse(raw);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function formatDate(value: number, withTime: boolean): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  const day = date.toISOString().slice(0, 10);
  return withTime ? `${day} ${date.toISOString().slice(11, 16)} UTC` : day;
}

function formatCurrency(value: number, code: string): string {
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: code }).format(value);
  } catch {
    // Non-ISO codes (crypto, points) have no currency format; the code itself
    // is the unit.
    return `${code} ${formatDecimal(value, 2)}`;
  }
}

function formatDecimal(value: number, decimals: number): string {
  return new Intl.NumberFormat('en-US', {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(value);
}

/** Render one raw payload value under a declared display format. */
export function formatBoundValue(raw: unknown, format: FormatSpec | undefined): string {
  // Dates route through the instant parser first: it carries the seconds/ms
  // magnitude rule and accepts ISO strings, so every date-shaped value renders
  // through one definition of "when it happened".
  if (format && (format.kind === 'date' || format.kind === 'datetime')) {
    const instant = parseTimestamp(raw);
    if (instant !== null) return formatDate(instant, format.kind === 'datetime');
    return rawToString(raw);
  }
  if (format) {
    const numeric = typeof raw === 'number'
      ? raw
      : typeof raw === 'string' && raw.trim() !== '' && Number.isFinite(Number(raw))
        ? Number(raw)
        : null;
    if (numeric !== null) {
      if (format.kind === 'currency') return formatCurrency(numeric / format.scale, format.code);
      if (format.kind === 'number') {
        return `${formatDecimal(numeric, format.decimals)}${format.unit ? ` ${format.unit}` : ''}`;
      }
    }
  }
  return rawToString(raw);
}

/** The faithful form: exactly what the source carries, bounded for a cell. */
export function rawToString(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'string') return raw.slice(0, MAX_CELL_CHARS);
  if (typeof raw === 'number' || typeof raw === 'boolean') return String(raw);
  const serialized = JSON.stringify(raw);
  if (serialized === undefined) return '';
  return serialized.length > MAX_CELL_CHARS
    ? `${serialized.slice(0, MAX_CELL_CHARS)}…`
    : serialized;
}