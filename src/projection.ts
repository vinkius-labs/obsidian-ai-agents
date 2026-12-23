import type {
  PromptComposition,
  RunUiEvent,
  RunStatus,
  ToolConfirmationRequest,
  UserQuestionRequest,
} from './types';

/**
 * The projection: the cloud's fold of the run's event stream, straight onto
 * the shapes the cloud renders. Every field below already travels in the SSE
 * frames and the trace replay; the plugin now reads them all instead of only
 * the ones the old sketch kept.
 */

export interface StepShape {
  kind: 'narration' | 'reasoning' | 'planning' | 'iteration' | 'capability';
  title: string;
  status: StepStatus;
  inputPreview?: string;
  connectorName?: string;
}

export type StepStatus = 'active' | 'awaiting-confirmation' | 'completed' | 'error' | 'rejected';

export interface ProjectionStep extends StepShape {
  id: string;
  intent?: string;
  connectorFaviconUrl?: string;
  outputPreview?: string;
  content?: string;
  durationMs?: number;
  depth?: number;
  startedAtMs?: number;
  lastAtMs?: number;
}

export interface SubagentEntry {
  id: string;
  taskIndex: number;
  role: 'leaf' | 'orchestrator';
  goal: string;
  status: 'active' | 'completed' | 'failed' | 'interrupted';
  content: string;
  agent?: { id: string; name: string };
  startedAt?: number;
  durationMs?: number;
  parentSubagentId?: string;
  cause?: 'user' | 'capacity' | 'system';
  steps: ProjectionStep[];
}

export interface ReasoningState {
  text: string;
  active: boolean;
}

export interface PendingAction {
  kind: 'capability-confirmation' | 'user-question' | 'credential-setup';
  id: string;
  request: unknown;
}

export interface PlanItem {
  id: string;
  content: string;
  status: 'pending' | 'in_progress' | 'completed' | 'cancelled';
}

export interface Projection {
  content: string;
  reasoning: ReasoningState;
  steps: ProjectionStep[];
  pending: PendingAction | null;
  plan: PlanItem[];
  subagents: SubagentEntry[];
  terminalReason?: string;
  /** The provider's own count for the prompt in flight, from `context-usage`
   *  frames: the context card's live reading (cloud GenerationProjection). */
  contextInputTokens: number;
  contextCacheReadTokens: number;
  promptComposition?: PromptComposition;
}

function emptyProjection(): Projection {
  return {
    content: '',
    reasoning: { text: '', active: false },
    steps: [],
    pending: null,
    plan: [],
    subagents: [],
    contextInputTokens: 0,
    contextCacheReadTokens: 0,
  };
}

interface StepPayload {
  id?: string;
  step?: RawStep;
  stepId?: string;
  delta?: string;
  content?: string;
  status?: string;
  durationMs?: number;
  outputPreview?: string;
  message?: string;
  request?: unknown;
  confirmationId?: string;
  questionId?: string;
  setupId?: string;
  subagent?: SubagentDescriptor;
  subagentId?: string;
  activity?: SubagentActivity;
  cause?: 'user' | 'capacity' | 'system';
  items?: RawPlanItem[];
  interrupted?: boolean;
  inputTokens?: number;
  cacheReadTokens?: number;
  composition?: PromptComposition;
}

interface RawStep {
  id?: string;
  kind?: string;
  title?: string;
  status?: string;
  intent?: string;
  connectorName?: string;
  connectorFaviconUrl?: string;
  inputPreview?: string;
  outputPreview?: string;
  content?: string;
  depth?: number;
  /** The step's own birth instant, stamped by the engine's trace collector
   *  and riding the wire on every step event: the run span, the per-row
   *  clocks and the "working for" headline derive from it. */
  startedAt?: number;
}

interface SubagentDescriptor {
  subagentId?: string;
  taskIndex?: number;
  role?: string;
  goal?: string;
  agent?: { id?: string; name?: string };
  startedAt?: number;
  parentSubagentId?: string;
}

interface SubagentActivity {
  type?: string;
  delta?: string;
  step?: RawStep;
  stepId?: string;
  content?: string;
  status?: string;
  durationMs?: number;
  outputPreview?: string;
  interrupted?: boolean;
}

interface RawPlanItem {
  id?: string;
  content?: string;
  status?: string;
}

export function projectRunEvents(events: RunUiEvent[]): Projection {
  const projection = emptyProjection();
  const stepIndex = new Map<string, number>();
  const subagentIndex = new Map<string, number>();

  for (const event of events) {
    const payload = (event.payload ?? {}) as StepPayload;
    switch (event.type) {
      case 'text-delta':
        projection.content += payload.delta ?? '';
        break;
      case 'content-replace':
        projection.content = payload.content ?? '';
        break;
      case 'context-usage':
        projection.contextInputTokens = payload.inputTokens ?? 0;
        if (payload.cacheReadTokens !== undefined) {
          projection.contextCacheReadTokens = payload.cacheReadTokens;
        }
        if (payload.composition !== undefined) projection.promptComposition = payload.composition;
        break;
      case 'reasoning-started': {
        const step = asStep(projection, stepIndex, payload.step, 'reasoning', event.atMs);
        if (step !== null && step.content !== undefined) projection.reasoning = { text: step.content, active: true };
        else projection.reasoning = { text: projection.reasoning.text, active: true };
        break;
      }
      case 'reasoning-delta': {
        const step = findStep(projection, stepIndex, payload.stepId);
        const delta = payload.delta ?? '';
        projection.reasoning = { text: projection.reasoning.text + delta, active: true };
        if (step !== null) step.content = (step.content ?? '') + delta;
        if (step !== null && event.atMs !== undefined) step.lastAtMs = event.atMs;
        break;
      }
      case 'reasoning-replace': {
        const step = findStep(projection, stepIndex, payload.stepId);
        projection.reasoning = { text: payload.content ?? '', active: true };
        if (step !== null) step.content = payload.content ?? '';
        break;
      }
      case 'reasoning-completed': {
        const step = findStep(projection, stepIndex, payload.stepId);
        if (step !== null) {
          step.status = payload.status === 'completed' && payload.interrupted !== true ? 'completed' : 'rejected';
          step.durationMs = payload.durationMs;
          if (event.atMs !== undefined) step.lastAtMs = event.atMs;
        }
        projection.reasoning = { ...projection.reasoning, active: false };
        break;
      }
      case 'narration': {
        asStep(projection, stepIndex, payload.step, 'narration', event.atMs);
        break;
      }
      case 'iteration-started': {
        asStep(projection, stepIndex, payload.step, 'iteration', event.atMs);
        break;
      }
      case 'iteration-completed': {
        const step = findStep(projection, stepIndex, payload.stepId);
        if (step !== null) {
          step.status = 'completed';
          step.durationMs = payload.durationMs;
          step.outputPreview = payload.outputPreview;
          step.content = step.content ?? payload.content;
          if (event.atMs !== undefined) step.lastAtMs = event.atMs;
        }
        break;
      }
      case 'capability-started': {
        asStep(projection, stepIndex, payload.step, 'capability', event.atMs);
        break;
      }
      case 'capability-status-changed': {
        if (payload.stepId !== undefined && payload.status !== undefined) {
          const step = findStep(projection, stepIndex, payload.stepId);
          if (step !== null) {
            step.status = toStepStatus(payload.status);
            if (event.atMs !== undefined) step.lastAtMs = event.atMs;
          }
        }
        break;
      }
      case 'capability-completed': {
        if (payload.stepId !== undefined) {
          const step = findStep(projection, stepIndex, payload.stepId);
          if (step !== null) {
            step.status = toTerminalStepStatus(payload.status);
            step.durationMs = payload.durationMs;
            step.outputPreview = payload.outputPreview ?? step.outputPreview;
            if (event.atMs !== undefined) step.lastAtMs = event.atMs;
          }
        }
        break;
      }
      case 'capability-confirmation-required':
        projection.pending = {
          kind: 'capability-confirmation',
          id: valueOf((payload.request as ToolConfirmationRequest | undefined)?.confirmationId),
          request: payload.request,
        };
        break;
      case 'capability-confirmation-resolved':
        if (projection.pending?.kind === 'capability-confirmation' && projection.pending.id === payload.confirmationId) {
          projection.pending = null;
        }
        break;
      case 'user-question-required':
        projection.pending = {
          kind: 'user-question',
          id: valueOf((payload.request as UserQuestionRequest | undefined)?.questionId),
          request: payload.request,
        };
        break;
      case 'user-question-resolved':
        if (projection.pending?.kind === 'user-question' && projection.pending.id === payload.questionId) {
          projection.pending = null;
        }
        break;
      case 'credential-setup-required':
        projection.pending = {
          kind: 'credential-setup',
          id: valueOf(payload.setupId),
          request: payload.request,
        };
        break;
      case 'credential-setup-resolved':
        if (projection.pending?.kind === 'credential-setup' && projection.pending.id === payload.setupId) {
          projection.pending = null;
        }
        break;
      case 'deliberation-awaiting':
        // A live-only liveness signal, as the cloud keeps it: the model has
        // gone silent past its heartbeat and the surface shows the waiting
        // phrase. It folds no state (the flag lives on the run watch, not the
        // projection), and a replay must not resurrect a stale one.
        break;
      case 'todo-updated':
        projection.plan = asPlanItems(payload.items);
        break;
      case 'subagent-started':
        addSubagent(projection, subagentIndex, payload.subagent, event.atMs);
        break;
      case 'subagent-activity':
        applySubagentActivity(projection, subagentIndex, payload.subagentId, payload.activity, event.atMs);
        break;
      case 'subagent-completed': {
        if (payload.subagentId !== undefined) {
          const at = subagentIndex.get(payload.subagentId);
          const entry = at !== undefined ? projection.subagents[at] : undefined;
          if (entry !== undefined) {
            const next = payload.status ?? 'completed';
            entry.status = next === 'active' || next === 'failed' || next === 'interrupted' ? next : 'completed';
            entry.durationMs = payload.durationMs;
            entry.cause = payload.cause;
            entry.content = entry.content || payload.content || '';
          }
        }
        break;
      }
      case 'failed':
        projection.terminalReason = payload.message ?? 'The run failed.';
        break;
      case 'cancelled':
        projection.terminalReason = 'The run was cancelled.';
        break;
      case 'completed':
        break;
      default:
        break;
    }
  }
  return projection;
}

export type RunScreenState =
  | 'created'
  | 'running'
  | 'waiting-user'
  | 'completed'
  | 'failed'
  | 'cancelled';

export function runState(
  status: RunStatus | null | undefined,
  hasPending: boolean,
): RunScreenState {
  if (status === 'completed') return 'completed';
  if (status === 'failed-system') return 'failed';
  if (status === 'cancelled') return 'cancelled';
  if (hasPending) return 'waiting-user';
  return 'running';
}

export function isLiveRunStatus(status: RunStatus | null | undefined): boolean {
  return status !== 'completed' && status !== 'failed-system' && status !== 'cancelled';
}

export const TERMINAL_RUN_EVENTS: ReadonlySet<string> = new Set(['completed', 'failed', 'cancelled']);

/**
 * The engine's steps arrive whole on `started` events: kind, title, intent,
 * the connector's name and favicon, even the first input preview. The plugin
 * used to keep only an id, a title and a status; every field below is what
 * the cloud's rows are written from.
 */
function asStep(
  projection: Projection,
  index: Map<string, number>,
  raw: RawStep | undefined,
  fallbackKind: ProjectionStep['kind'],
  atMs?: number,
): ProjectionStep {
  const id = raw?.id ?? `${fallbackKind}-${projection.steps.length}-${index.size}`;
  // The engine's clock wins: the step's own birth instant, falling back to
  // when this event arrived, so live and replayed runs share one timeline.
  const bornAtMs = raw?.startedAt ?? atMs;
  const existing = findStep(projection, index, id);
  if (existing !== null) {
    existing.title = raw?.title || existing.title;
    existing.intent = raw?.intent ?? existing.intent;
    existing.connectorName = raw?.connectorName ?? existing.connectorName;
    existing.connectorFaviconUrl = raw?.connectorFaviconUrl ?? existing.connectorFaviconUrl;
    existing.inputPreview = raw?.inputPreview ?? existing.inputPreview;
    existing.content = raw?.content ?? existing.content;
    existing.status = raw?.status !== undefined ? toStepStatus(raw.status) : existing.status;
    if (raw?.depth !== undefined) existing.depth = raw.depth;
    // A second start of the same step (a reasoning block reopened mid-stream)
    // re-births it, closing the first span where the next begins.
    if (raw?.startedAt !== undefined) existing.startedAtMs = raw.startedAt;
    if (atMs !== undefined) existing.lastAtMs = atMs;
    return existing;
  }
  const step: ProjectionStep = {
    id,
    kind: asKind(raw?.kind, fallbackKind),
    title: raw?.title ?? '',
    status: toStepStatus(raw?.status),
    startedAtMs: bornAtMs,
    lastAtMs: bornAtMs,
  };
  if (raw?.intent !== undefined) step.intent = raw.intent;
  if (raw?.connectorName !== undefined) step.connectorName = raw.connectorName;
  if (raw?.connectorFaviconUrl !== undefined) step.connectorFaviconUrl = raw.connectorFaviconUrl;
  if (raw?.inputPreview !== undefined) step.inputPreview = raw.inputPreview;
  if (raw?.outputPreview !== undefined) step.outputPreview = raw.outputPreview;
  if (raw?.content !== undefined) step.content = raw.content;
  if (raw?.depth !== undefined) step.depth = raw.depth;
  index.set(id, projection.steps.length);
  projection.steps.push(step);
  return step;
}

function findStep(
  projection: Projection,
  index: Map<string, number>,
  id: string | undefined,
): ProjectionStep | null {
  if (id === undefined) return null;
  const at = index.get(id);
  return at !== undefined ? projection.steps[at] ?? null : null;
}

function asKind(raw: string | undefined, fallback: ProjectionStep['kind']): ProjectionStep['kind'] {
  if (raw === 'narration' || raw === 'reasoning' || raw === 'capability' || raw === 'planning') return raw;
  return fallback;
}

function addSubagent(
  projection: Projection,
  index: Map<string, number>,
  descriptor: SubagentDescriptor | undefined,
  atMs?: number,
): void {
  const id = descriptor?.subagentId ?? `subagent-${projection.subagents.length}`;
  if (index.has(id)) return;
  index.set(id, projection.subagents.length);
  const entry: SubagentEntry = {
    id,
    taskIndex: descriptor?.taskIndex ?? 0,
    role: descriptor?.role === 'orchestrator' ? 'orchestrator' : 'leaf',
    goal: descriptor?.goal ?? '',
    status: 'active',
    content: '',
    startedAt: descriptor?.startedAt ?? atMs,
    steps: [],
  };
  if (descriptor?.agent?.id !== undefined && descriptor.agent.name !== undefined) {
    entry.agent = { id: descriptor.agent.id, name: descriptor.agent.name };
  }
  if (descriptor?.parentSubagentId !== undefined) entry.parentSubagentId = descriptor.parentSubagentId;
  projection.subagents.push(entry);
}

/**
 * A subagent runs its own stream: its own reasoning, narration and calls, in
 * the same shapes as the main run. The cloud keeps each subagent's steps and
 * renders the live one inside its row; the plugin now does the same.
 */
function applySubagentActivity(
  projection: Projection,
  index: Map<string, number>,
  subagentId: string | undefined,
  activity: SubagentActivity | undefined,
  atMs?: number,
): void {
  if (subagentId === undefined || activity === undefined) return;
  const at = index.get(subagentId);
  const entry = at !== undefined ? projection.subagents[at] : undefined;
  if (entry === undefined) return;
  switch (activity.type) {
    case 'text-delta':
      entry.content += activity.delta ?? '';
      break;
    case 'reasoning-started':
      asSubagentStep(entry, activity.step, 'reasoning', atMs);
      break;
    case 'reasoning-delta': {
      const step = findSubagentStep(entry, activity.stepId);
      if (step !== null) {
        step.content = (step.content ?? '') + (activity.delta ?? '');
        if (atMs !== undefined) step.lastAtMs = atMs;
      }
      break;
    }
    case 'reasoning-replace': {
      const step = findSubagentStep(entry, activity.stepId);
      if (step !== null) step.content = activity.content ?? '';
      break;
    }
    case 'reasoning-completed': {
      const step = findSubagentStep(entry, activity.stepId);
      if (step !== null) {
        step.status = activity.interrupted === true ? 'rejected' : 'completed';
        step.durationMs = activity.durationMs;
        if (atMs !== undefined) step.lastAtMs = atMs;
      }
      break;
    }
    case 'narration':
      asSubagentStep(entry, activity.step, 'narration', atMs);
      break;
    case 'iteration-started':
      asSubagentStep(entry, activity.step, 'iteration', atMs);
      break;
    case 'iteration-completed': {
      const step = findSubagentStep(entry, activity.stepId);
      if (step !== null) {
        step.status = 'completed';
        step.durationMs = activity.durationMs;
        step.outputPreview = activity.outputPreview;
        step.content = step.content ?? activity.content;
        if (atMs !== undefined) step.lastAtMs = atMs;
      }
      break;
    }
    case 'capability-started':
      asSubagentStep(entry, activity.step, 'capability', atMs);
      break;
    case 'capability-status-changed': {
      const step = findSubagentStep(entry, activity.stepId);
      if (step !== null && activity.status !== undefined) {
        step.status = toStepStatus(activity.status);
        if (atMs !== undefined) step.lastAtMs = atMs;
      }
      break;
    }
    case 'capability-completed': {
      const step = findSubagentStep(entry, activity.stepId);
      if (step !== null) {
        step.status = toTerminalStepStatus(activity.status);
        step.durationMs = activity.durationMs;
        step.outputPreview = activity.outputPreview ?? step.outputPreview;
        if (atMs !== undefined) step.lastAtMs = atMs;
      }
      break;
    }
    default:
      break;
  }
}

function asSubagentStep(
  entry: SubagentEntry,
  raw: RawStep | undefined,
  fallbackKind: ProjectionStep['kind'],
  atMs?: number,
): ProjectionStep {
  const id = raw?.id ?? `${fallbackKind}-${entry.steps.length}-${entry.id}`;
  const bornAtMs = raw?.startedAt ?? atMs;
  const existing = entry.steps.find((step) => step.id === id);
  if (existing !== undefined) {
    existing.title = raw?.title || existing.title;
    existing.intent = raw?.intent ?? existing.intent;
    existing.connectorName = raw?.connectorName ?? existing.connectorName;
    existing.connectorFaviconUrl = raw?.connectorFaviconUrl ?? existing.connectorFaviconUrl;
    existing.inputPreview = raw?.inputPreview ?? existing.inputPreview;
    existing.content = raw?.content ?? existing.content;
    existing.status = raw?.status !== undefined ? toStepStatus(raw.status) : existing.status;
    if (raw?.depth !== undefined) existing.depth = raw.depth;
    if (raw?.startedAt !== undefined) existing.startedAtMs = raw.startedAt;
    if (atMs !== undefined) existing.lastAtMs = atMs;
    return existing;
  }
  const step: ProjectionStep = {
    id,
    kind: asKind(raw?.kind, fallbackKind),
    title: raw?.title ?? '',
    status: toStepStatus(raw?.status),
    startedAtMs: bornAtMs,
    lastAtMs: bornAtMs,
  };
  if (raw?.intent !== undefined) step.intent = raw.intent;
  if (raw?.connectorName !== undefined) step.connectorName = raw.connectorName;
  if (raw?.connectorFaviconUrl !== undefined) step.connectorFaviconUrl = raw.connectorFaviconUrl;
  if (raw?.inputPreview !== undefined) step.inputPreview = raw.inputPreview;
  if (raw?.outputPreview !== undefined) step.outputPreview = raw.outputPreview;
  if (raw?.content !== undefined) step.content = raw.content;
  if (raw?.depth !== undefined) step.depth = raw.depth;
  entry.steps.push(step);
  return step;
}

function findSubagentStep(entry: SubagentEntry, id: string | undefined): ProjectionStep | null {
  if (id === undefined) return null;
  return entry.steps.find((step) => step.id === id) ?? null;
}

/**
 * The cloud's work summary for one subagent: how many calls it made, and the
 * distinct connectors it touched (up to the trail's limit).
 */
export function subagentWorkSummary(entry: SubagentEntry): { actionCount: number; connectors: Array<{ name: string; faviconUrl?: string }> } {
  const TRAIL_LIMIT = 6;
  let actionCount = 0;
  const connectors: Array<{ name: string; faviconUrl?: string }> = [];
  const seen = new Set<string>();
  for (const step of entry.steps) {
    if (step.kind !== 'capability') continue;
    actionCount += 1;
    const name = step.connectorName?.trim();
    if (!name || connectors.length >= TRAIL_LIMIT || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const faviconUrl = step.connectorFaviconUrl?.trim();
    connectors.push(faviconUrl ? { name, faviconUrl } : { name });
  }
  return { actionCount, connectors };
}

function asPlanItems(items: RawPlanItem[] | undefined): PlanItem[] {
  return (items ?? []).map((item, index) => ({
    id: item.id ?? `plan-${index}`,
    content: item.content ?? '',
    status: (item.status ?? 'pending') as PlanItem['status'],
  }));
}

function valueOf(value: string | undefined): string {
  return value ?? '';
}

function toStepStatus(status: string | undefined): StepStatus {
  if (status === 'error') return 'error';
  if (status === 'rejected') return 'rejected';
  if (status === 'awaiting-confirmation') return 'awaiting-confirmation';
  if (status === 'completed') return 'completed';
  return 'active';
}

function toTerminalStepStatus(status: string | undefined): StepStatus {
  if (status === 'error') return 'error';
  if (status === 'rejected') return 'rejected';
  return 'completed';
}