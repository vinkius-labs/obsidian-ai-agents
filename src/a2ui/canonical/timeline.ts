/** Ported from the Vinkius web app (logic identical). */

import { asArray, isPlainObject, str, text } from './helpers';

interface TimelineEvent {
  label: string;
  time?: string;
  detail?: string;
  icon?: string;
}

export interface TimelineBlock {
  type: 'timeline';
  events: TimelineEvent[];
}

function coerceEvent(raw: unknown): TimelineEvent | null {
  if (!isPlainObject(raw)) {
    const label = str(raw);
    return label ? { label } : null;
  }
  const label = str(raw.label ?? raw.title ?? raw.event);
  if (!label) return null;
  const time = str(raw.time ?? raw.date ?? raw.when);
  const detail = text(raw.detail ?? raw.description, 800);
  const icon = str(raw.icon);
  return { label, ...(time ? { time } : {}), ...(detail ? { detail } : {}), ...(icon ? { icon } : {}) };
}

export function canonicalTimelineBlock(record: Record<string, unknown>): TimelineBlock | null {
  const events = asArray(record.events ?? record.items)
    .map(coerceEvent)
    .filter((e): e is TimelineEvent => e !== null)
    .slice(0, 100);
  return events.length > 0 ? { type: 'timeline', events } : null;
}