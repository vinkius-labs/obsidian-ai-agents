import { capabilityActionDictionary, type ActionStep } from './actions';
import type { ProjectionStep } from './projection';

/**
 * The trace flow, ported from the cloud's activity-timeline.ts: which steps
 * become rows, and when neighbours fold into one cluster row. A row carries
 * the intent of the call as a note when no earlier decision row already
 * said them.
 */

export type FlowItem =
  | { kind: 'thinking'; step: ProjectionStep }
  | { kind: 'decision'; step: ProjectionStep }
  | { kind: 'prose'; step: ProjectionStep }
  | { kind: 'row'; step: ProjectionStep; note?: string };

export type FlowSegment =
  | { kind: 'single'; item: FlowItem }
  | { kind: 'cluster'; items: FlowItem[] };

const sameWords = (a: string, b: string): boolean =>
  a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase();

export function buildFlow(steps: readonly ProjectionStep[]): FlowItem[] {
  const items: FlowItem[] = [];
  // What the latest decision row told the user: a call narrated the same
  // way says nothing new.
  let narrated: string | null = null;
  for (const step of steps) {
    if (step.kind === 'reasoning') {
      items.push({ kind: 'thinking', step });
      continue;
    }
    if (step.kind === 'planning') {
      items.push({ kind: 'decision', step });
      narrated = step.outputPreview?.trim() || null;
      continue;
    }
    if (step.kind === 'narration') {
      items.push({ kind: 'prose', step });
      continue;
    }
    const intent = step.intent?.trim();
    items.push(intent && !(narrated !== null && sameWords(intent, narrated))
      ? { kind: 'row', step, note: intent }
      : { kind: 'row', step });
  }
  return items;
}

/** Rows fold together when they sit next to each other and tell the same story. */
function clusterKey(item: FlowItem): string | null {
  if (item.kind !== 'row') return null;
  const { step } = item;
  const tense = step.status === 'active' || step.status === 'awaiting-confirmation' ? 'live' : 'past';
  const action = capabilityActionDictionary.resolve(step as ActionStep, tense) ?? step.title;
  return `${step.status}|${step.connectorFaviconUrl ?? ''}|${action}`;
}

export function groupFlow(items: readonly FlowItem[]): FlowSegment[] {
  const segments: FlowSegment[] = [];
  let run: FlowItem[] = [];
  let key: string | null = null;
  const seal = (): void => {
    if (run.length === 0) return;
    if (key !== null && run.length > 1) segments.push({ kind: 'cluster', items: run });
    else {
      const item = run[0];
      if (item !== undefined) segments.push({ kind: 'single', item });
    }
    run = [];
    key = null;
  };
  for (const item of items) {
    const itemKey = clusterKey(item);
    if (itemKey !== null && itemKey === key) {
      run.push(item);
      continue;
    }
    seal();
    run = [item];
    key = itemKey;
  }
  seal();
  return segments;
}

/**
 * The narration's first sentence and the rest. The first sentence is the
 * headline of what the agent reports and reads bold; the rest is its detail.
 * A sentence ends at . ! ? or … followed by space and a capital, a digit or
 * an opening quote, so "e.g. this" or "3.5 km" never split.
 */
export function narrationLead(text: string): { lead: string; rest?: string } {
  const match = /^([\s\S]{8,}?[.!?…])\s+(?=[\p{Lu}\p{N}"“«¿¡])([\s\S]+)$/u.exec(text);
  return match !== null && match[1] !== undefined
    ? { lead: match[1], rest: match[2] }
    : { lead: text };
}

/** The steps the cloud renders: user-facing steps, minus hidden plumbing. */
export function isRenderableStep(step: ProjectionStep): boolean {
  if (step.kind === 'narration' && step.id.startsWith('termination:')) return false;
  if (step.kind === 'reasoning') return true;
  if (step.kind !== 'capability' && step.kind !== 'iteration') return true;
  if (step.title === 'ask_user') return false;
  return true;
}