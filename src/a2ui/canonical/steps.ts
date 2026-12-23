/** Ported from the Vinkius web app (logic identical). */

import { asArray, isPlainObject, str, text } from './helpers';

type StepStatus = 'done' | 'active' | 'pending';

export interface Step {
  label: string;
  detail?: string;
  status: StepStatus;
}

export interface StepsBlock {
  type: 'steps';
  steps: Step[];
}

function coerceStatus(raw: unknown): StepStatus {
  const value = str(raw).toLowerCase();
  if (value === 'done' || value === 'complete' || value === 'completed') return 'done';
  if (value === 'active' || value === 'current' || value === 'in_progress' || value === 'in-progress') return 'active';
  return 'pending';
}

function coerceStep(raw: unknown): Step | null {
  if (!isPlainObject(raw)) {
    const label = str(raw);
    return label ? { label, status: 'pending' } : null;
  }
  const label = str(raw.label ?? raw.title ?? raw.step ?? raw.name);
  if (!label) return null;
  const detail = text(raw.detail ?? raw.description, 800);
  return { label, status: coerceStatus(raw.status ?? raw.state), ...(detail ? { detail } : {}) };
}

export function canonicalStepsBlock(record: Record<string, unknown>): StepsBlock | null {
  const steps = asArray(record.steps ?? record.items)
    .map(coerceStep)
    .filter((s): s is Step => s !== null)
    .slice(0, 100);
  return steps.length > 0 ? { type: 'steps', steps } : null;
}