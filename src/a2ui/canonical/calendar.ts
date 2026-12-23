/** Ported from the Vinkius web app (logic identical). */

import { asArray, isPlainObject, str, text } from './helpers';
import type { CanvasTone } from './helpers';

export type CalendarTone = CanvasTone;

export interface CalendarEvent {
  date: string;
  label: string;
  time?: string;
  detail?: string;
  tone?: CalendarTone;
}

export interface CalendarBlock {
  type: 'calendar';
  month: string;
  events: CalendarEvent[];
}

const TONES: CalendarTone[] = ['default', 'accent', 'success', 'warning', 'danger'];

const pad2 = (value: number): string => String(value).padStart(2, '0');

function toIsoDate(value: unknown): string {
  const raw = str(value).trim();
  if (!raw) return '';
  const parts = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(raw);
  if (parts) {
    const y = parts[1] ?? '';
    const month = Number(parts[2]);
    const day = Number(parts[3]);
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) return `${y}-${pad2(month)}-${pad2(day)}`;
  }
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) return '';
  return `${parsed.getFullYear()}-${pad2(parsed.getMonth() + 1)}-${pad2(parsed.getDate())}`;
}

function toIsoMonth(value: unknown): string {
  const raw = str(value).trim();
  const parts = /^(\d{4})[-/.](\d{1,2})/.exec(raw);
  if (!parts) return '';
  const month = Number(parts[2]);
  return month >= 1 && month <= 12 ? `${parts[1]}-${pad2(month)}` : '';
}

function coerceEvent(raw: unknown): CalendarEvent | null {
  if (!isPlainObject(raw)) return null;
  const date = toIsoDate(raw.date ?? raw.day ?? raw.when ?? raw.start);
  const label = str(raw.label ?? raw.title ?? raw.event ?? raw.name);
  if (!date || !label) return null;
  const time = str(raw.time ?? raw.at);
  const detail = text(raw.detail ?? raw.description, 800);
  const rawTone = str(raw.tone ?? raw.status ?? raw.kind).toLowerCase();
  const tone = TONES.includes(rawTone as CalendarTone) ? (rawTone as CalendarTone) : undefined;
  return {
    date,
    label,
    ...(time ? { time } : {}),
    ...(detail ? { detail } : {}),
    ...(tone ? { tone } : {}),
  };
}

export function canonicalCalendarBlock(record: Record<string, unknown>): CalendarBlock | null {
  const events = asArray(record.events ?? record.items ?? record.days)
    .map(coerceEvent)
    .filter((e): e is CalendarEvent => e !== null)
    .slice(0, 200);
  if (events.length === 0) return null;
  const first = events[0];
  if (first === undefined) return null;
  const earliest = events.reduce((min, e) => (e.date < min ? e.date : min), first.date);
  const month = toIsoMonth(record.month ?? record.date) || earliest.slice(0, 7);
  return { type: 'calendar', month, events };
}