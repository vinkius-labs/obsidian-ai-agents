import { MarkdownRenderer, setIcon, Component, type App } from 'obsidian';
import { capabilityActionDictionary, summarizeRepeatedSteps } from '../actions';
import {
  buildFlow,
  groupFlow,
  isRenderableStep,
  narrationLead,
  type FlowItem,
  type FlowSegment,
} from '../trace-flow';
import type { Projection, ProjectionStep, SubagentEntry } from '../projection';
import { subagentWorkSummary } from '../projection';
import { BRAND_ICON_NAME } from './brand';

/**
 * The generation trace, ported from the cloud's AssistantGenerationTrace
 * plus its subagent rows: the chain is bare on the page, each call is one
 * row (clock, orbit mark, the action the cloud writes for it, the intent as
 * a note, the duration at the end), repeated calls fold into one row with a
 * count, and every subagent owns a row of its own with its live beat, its
 * connectors and its rail of recent steps. Clicking a row opens what the
 * call carries.
 */

function humanDuration(totalSeconds: number): string {
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = Math.floor(totalSeconds % 60);
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return minutes > 0 ? `${hours}h ${minutes}m` : `${hours}h`;
  if (minutes > 0) return seconds > 0 ? `${minutes}m ${seconds}s` : `${minutes}m`;
  return `${seconds}s`;
}

function compactDuration(ms: number): string {
  if (ms < 100) return '';
  const seconds = ms / 1000;
  if (seconds < 10) return `${seconds.toFixed(1)}s`;
  if (seconds < 60) return `${Math.round(seconds)}s`;
  return humanDuration(seconds);
}

function elapsedLabel(elapsedMs: number): string {
  return humanDuration(Math.max(1, Math.round(elapsedMs / 1000)));
}

function stepClockLabel(startedAtMs: number | undefined): string | null {
  if (startedAtMs === undefined || !Number.isFinite(startedAtMs)) return null;
  const date = new Date(startedAtMs);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/** Marks a label whose text is an elapsed time that advances with nowMs, so
 *  tickTraceClocks can refresh it in place instead of rebuilding the trace. */
function markClock(host: HTMLElement, startedAtMs: number): void {
  host.setAttribute('data-clock-start', String(startedAtMs));
}

/** Advances every live clock in place. Rebuilding the trace for each tick
 *  would restart its spin and sheen animations; text updates do not. */
export function tickTraceClocks(host: HTMLElement, nowMs: number): void {
  host.querySelectorAll<HTMLElement>('[data-clock-start]').forEach((el) => {
    const start = Number(el.getAttribute('data-clock-start'));
    if (!Number.isFinite(start) || start <= 0) return;
    const prefix = el.getAttribute('data-clock-prefix') ?? '';
    const suffix = el.getAttribute('data-clock-suffix') ?? '';
    const next = `${prefix}${elapsedLabel(Math.max(0, nowMs - start))}${suffix}`;
    if (el.textContent !== next) el.setText(next);
  });
}

export class TraceState {
  private readonly collapsedClusters = new Set<string>();
  private readonly seenActive: Set<string> = new Set();
  private readonly stallTrackers = new Map<string, { lastLen: number; changedAtMs: number }>();
  private readonly heldLatches = new Map<string, HeldRecord>();
  private traceCollapsed = false;
  /** The cloud's railStartRef: when the live trace has no step clocks yet,
   *  the elapsed phrase counts from the moment the rail first streamed. */
  private railStartMs: number | undefined;

  isClusterExpanded(id: string): boolean {
    return !this.collapsedClusters.has(id);
  }

  ensureRailStart(nowMs: number, hasSpan: boolean): void {
    if (!hasSpan && this.railStartMs === undefined) this.railStartMs = nowMs;
  }

  railElapsedMs(nowMs: number): number | undefined {
    return this.railStartMs !== undefined ? nowMs - this.railStartMs : undefined;
  }

  /** Clear the per-run liveness state: a new run must not inherit the last
   *  run's stalled thought or held working line, and the rail clock must
   *  restart from the new run's own opening frame. */
  resetLive(): void {
    this.stallTrackers.clear();
    this.heldLatches.clear();
    this.railStartMs = undefined;
  }

  toggleCluster(id: string): void {
    if (this.collapsedClusters.has(id)) this.collapsedClusters.delete(id);
    else this.collapsedClusters.add(id);
  }

  /** The folded cluster ids, stable order: the structure signature keys off
   *  them, so opening a cluster reads as a structure move, not a patch. */
  collapsedClusterIds(): string[] {
    return [...this.collapsedClusters].sort();
  }

  get isTraceCollapsed(): boolean {
    return this.traceCollapsed;
  }

  setTraceCollapsed(value: boolean): void {
    this.traceCollapsed = value;
  }

  /** True when a subagent finished: its row glows once, as the cloud's does. */
  rememberSubagent(entry: SubagentEntry): boolean {
    const wasActive = this.seenActive.has(entry.id);
    if (entry.status === 'active') this.seenActive.add(entry.id);
    return wasActive && entry.status !== 'active';
  }

  /**
   * The raw silence signal the cloud's useThinkingStall derives: a growing
   * content stream, quiet for longer than THINKING_STALL_MS.
   */
  contentSilent(key: string, active: boolean, contentLen: number, nowMs: number): boolean {
    let tracker = this.stallTrackers.get(key);
    if (tracker === undefined || contentLen !== tracker.lastLen) {
      tracker = { lastLen: contentLen, changedAtMs: nowMs };
      this.stallTrackers.set(key, tracker);
      return false;
    }
    if (!active) {
      this.stallTrackers.delete(key);
      return false;
    }
    return nowMs - tracker.changedAtMs > THINKING_STALL_MS;
  }

  /**
   * The cloud's useHeld, render-driven: once on, it holds at least
   * STALL_HOLD_MIN_MS; it is let go only after the held time has passed and
   * the signal has stayed off for STALL_RELEASE_MS.
   */
  heldLatch(key: string, on: boolean, nowMs: number): boolean {
    let record = this.heldLatches.get(key);
    if (record === undefined) {
      record = { held: on, shownAtMs: nowMs, releaseAtMs: 0, releaseScheduled: false };
      this.heldLatches.set(key, record);
    }
    if (on && !record.held) {
      record.held = true;
      record.shownAtMs = nowMs;
      record.releaseScheduled = false;
    }
    if (!on && record.held && !record.releaseScheduled) {
      record.releaseAtMs = Math.max(nowMs + STALL_RELEASE_MS, record.shownAtMs + STALL_HOLD_MIN_MS);
      record.releaseScheduled = true;
    }
    if (record.held && record.releaseScheduled && nowMs >= record.releaseAtMs) {
      record.held = false;
      record.releaseScheduled = false;
    }
    return on || record.held;
  }

  /**
   * The thought stream's pause, held steady like the cloud's
   * useHeldThinkingStall: the tape dims 400 ms after the last character, the
   * dim holds at least 1800 ms, and it is let go 1400 ms after the text
   * flows again. A stream that arrives in bursts therefore reads as one
   * steady pause instead of a light switching on and off.
   */
  thinkingStallHeld(stepId: string, active: boolean, contentLen: number, nowMs: number): boolean {
    const key = `thinking:${stepId}`;
    if (!active) this.heldLatches.delete(key);
    return active && this.heldLatch(key, this.contentSilent(key, active, contentLen, nowMs), nowMs);
  }
}

interface HeldRecord {
  held: boolean;
  shownAtMs: number;
  releaseAtMs: number;
  releaseScheduled: boolean;
}

type RunOutcome = 'completed' | 'failed' | 'stopped';

const TICKER_TAIL_CHARS = 1800;
const THOUGHT_TAIL_CHARS = 600;
const RECENT_ACTIONS = 3;
/** How long the thought stream may stay silent before the tape reads paused. */
const THINKING_STALL_MS = 400;
/** Once the tape shows the pause, it keeps showing it at least this long. */
const STALL_HOLD_MIN_MS = 1800;
/** Text must flow again this long, without another pause, before the pause is let go. */
const STALL_RELEASE_MS = 1400;

export interface TraceContext {
  projection: Projection;
  live: boolean;
  waiting: boolean;
  outcome: RunOutcome;
  state: TraceState;
  nowMs: number;
  /** The chat surface the row and subagent detail panels open over. */
  overlayHost: HTMLElement;
  /** The host app, so markdown prose rows render through the live renderer. */
  app: App;
  onRedraw: () => void;
  /** The view that hosts the trace, for rendering markdown prose rows. */
  component?: Component;
  /** The build's patch registry, filled by renderGenerationTrace. */
  dom?: TraceDom;
}

/**
 * What the last build kept ready for a text-only patch: the tape's sliding
 * text (the thought stream) and the subagent beat's tail. A patch is legal
 * only while the structure signature is unchanged: same steps, same statuses,
 * same clusters and subagents, so the text nodes stay put and their spin,
 * sheen and orbit animations run on instead of restarting.
 */
interface TraceDom {
  structure: string;
  tapes: Array<{ stepId: string; row: HTMLElement; text: HTMLElement }>;
  beats: Array<{ subagentId: string; text: HTMLElement }>;
}

const traceDom = new WeakMap<HTMLElement, TraceDom>();

/** Everything that a rebuild would change, in one string. Text that grows
 *  inside a stable structure is deliberately kept out: that grows in place. */
function structureSignature(context: TraceContext): string {
  const projection = context.projection;
  const parts: string[] = [
    context.live ? 'live' : 'settled',
    context.outcome,
    String(context.waiting),
    projection.pending?.id ?? '',
  ];
  for (const id of context.state.collapsedClusterIds()) parts.push(`fold:${id}`);
  const flow = buildFlow(projection.steps.filter(isRenderableStep));
  for (const item of flow) {
    const step = item.step;
    parts.push(`${step.kind}|${step.id}|${step.status}|${step.title}|${step.outputPreview?.length ?? 0}`);
  }
  for (const view of subagentViews(projection)) {
    parts.push(`sub:${view.entry.id}|${view.entry.status}|${view.now.kind}`);
    for (const step of view.recent) parts.push(`sr:${step.id}|${step.status}`);
  }
  return parts.join(',');
}

/** Patches the text that changed since the last build, in place. Returns
 *  false when the structure moved: the caller rebuilds. */
export function patchGenerationTrace(host: HTMLElement, context: TraceContext): boolean {
  const dom = traceDom.get(host);
  if (dom === undefined) return false;
  if (structureSignature(context) !== dom.structure) return false;
  for (const tape of dom.tapes) patchThinkingTape(tape, context);
  for (const beat of dom.beats) patchSubagentBeat(beat, context);
  return true;
}

function patchThinkingTape(tape: { stepId: string; row: HTMLElement; text: HTMLElement }, context: TraceContext): void {
  const step = context.projection.steps.find((item) => item.id === tape.stepId);
  if (step === undefined || step.kind !== 'reasoning' || step.status !== 'active') return;
  const raw = (step.content ?? '').replace(/\s+/g, ' ');
  const text = raw.length > TICKER_TAIL_CHARS ? `…${raw.slice(-TICKER_TAIL_CHARS)}` : raw.trimStart();
  if (tape.text.textContent !== text) {
    tape.text.setText(text);
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) positionTapeAtTail(tape.text);
  }
  const viewport = tape.text.parentElement;
  if (viewport !== null && viewport.getAttribute('data-empty') !== null) {
    viewport.removeAttribute('data-empty');
  }
  const stalled = context.state.thinkingStallHeld(step.id, true, raw.length, context.nowMs);
  tape.row.toggleAttribute('data-stalled', stalled);
  // The clock appears when the thought passes a second and grows in place
  // from then on; spanMs only advances, so there is nothing to take away.
  const spanMs = step.startedAtMs !== undefined ? Math.max(0, context.nowMs - step.startedAtMs) : 0;
  if (spanMs >= 1000) {
    const meta = tape.row.querySelector<HTMLElement>('.vink-row-meta');
    if (meta === null) {
      const metaEl = tape.row.createDiv({ cls: 'vink-row-meta', text: elapsedLabel(spanMs) });
      if (step.startedAtMs !== undefined) markClock(metaEl, step.startedAtMs);
    }
  }
}

function patchSubagentBeat(beat: { subagentId: string; text: HTMLElement }, context: TraceContext): void {
  const entry = context.projection.subagents.find((item) => item.id === beat.subagentId);
  if (entry === undefined || entry.status !== 'active') return;
  const now = currentBeat(entry);
  if (now.kind !== 'thinking' || now.thought === undefined) return;
  if (beat.text.textContent !== now.thought) beat.text.setText(now.thought);
}

export function renderGenerationTrace(host: HTMLElement, context: TraceContext): void {
  const dom: TraceDom = { structure: structureSignature(context), tapes: [], beats: [] };
  context.dom = dom;
  traceDom.set(host, dom);
  const settled = !context.live;
  const adverse = settled && context.outcome !== 'completed';
  const collapsible = settled && !adverse;
  const expanded = !context.state.isTraceCollapsed || adverse;
  const root = collapsible
    ? host.createEl('details', { cls: 'callout is-collapsible vink-trace' })
    : host.createDiv('callout vink-trace');
  root.setAttribute('data-callout', calloutTone(context));
  if (root instanceof HTMLDetailsElement) root.open = expanded;

  const steps = context.projection.steps.filter(isRenderableStep);
  const runningCount = steps.filter((step) => step.kind === 'capability' && step.status === 'active').length;
  const head = collapsible
    ? root.createEl('summary', { cls: 'callout-title' })
    : root.createDiv('callout-title');
  const label = head.createDiv({ cls: 'callout-title-inner vink-trace-label', text: headerLabel(context, steps) });
  if (context.live) {
    label.addClass('vink-sheen');
    const span = runSpanMs(steps, context.nowMs, true);
    context.state.ensureRailStart(context.nowMs, span !== undefined);
    const elapsed = span ?? context.state.railElapsedMs(context.nowMs);
    if (elapsed !== undefined) {
      label.setAttribute('data-clock-start', String(context.nowMs - elapsed));
      label.setAttribute(
        'data-clock-prefix',
        context.waiting ? 'Waiting on the provider for ' : 'Vinkius has been working for ',
      );
      label.setAttribute('data-clock-suffix', context.waiting ? '. Press Stop if it stays silent.' : '');
    }
  } else if (context.outcome !== 'completed') {
    label.addClass(`vink-outcome-${context.outcome}`);
  }
  if (context.live && runningCount > 1) {
    head.createDiv({ cls: 'vink-fact-pill', text: `${runningCount} in parallel` });
  }
  if (collapsible) {
    const fold = head.createDiv('callout-fold');
    setIcon(fold, 'lucide-chevron-down');
    if (!expanded) fold.addClass('is-collapsed');
    if (root instanceof HTMLDetailsElement) {
      root.addEventListener('toggle', () => {
        context.state.setTraceCollapsed(!root.open);
        fold.toggleClass('is-collapsed', !root.open);
      });
    }
  }

  const content = root.createDiv('callout-content vink-flow');
  if (!(context.live && context.projection.reasoning.active === false && steps.length === 0 && context.projection.subagents.length === 0)) {
    const flow = buildFlow(steps);
    const segments = groupFlow(flow);
    const spineRows: Array<'icon' | 'text'> = segments.map((segment) =>
      segment.kind === 'single' ? (segment.item.kind === 'row' ? 'icon' : 'text') : 'icon');
    if (context.projection.subagents.length > 0) spineRows.push('text');
    segments.forEach((segment, index) => {
      const hasPrevIcon = index > 0 && spineRows[index - 1] === 'icon';
      const hasNextIcon = index + 1 < spineRows.length && spineRows[index + 1] === 'icon';
      if (segment.kind === 'cluster') drawClusterBlock(content, segment, context, hasPrevIcon, hasNextIcon);
      else drawSingle(content, segment.item, context, hasPrevIcon, hasNextIcon);
    });
  }
  drawSubagents(content, context);
}

function calloutTone(context: TraceContext): string {
  if (!context.live) {
    if (context.outcome === 'failed') return 'danger';
    if (context.outcome === 'stopped') return 'warning';
    return 'success';
  }
  return 'info';
}

/** The chain's own header sentence, in the cloud's NowStrip words: one
 *  elapsed reading picks the phrase, so the run never sticks on "planning".
 *  With no step clocks yet the rail's own start supplies the reading. */
function headerLabel(context: TraceContext, steps: ProjectionStep[]): string {
  if (!context.live) {
    const duration = runDurationLabel(context, steps);
    if (context.outcome === 'failed') return `Vinkius failed after ${duration}`;
    if (context.outcome === 'stopped') return `Vinkius stopped after ${duration}`;
    return duration === '0s' ? 'Steps' : `Vinkius worked for ${duration}`;
  }
  const elapsed = runSpanMs(steps, context.nowMs, true) ?? context.state.railElapsedMs(context.nowMs);
  if (context.waiting) {
    return elapsed === undefined
      ? 'Waiting on the provider'
      : `Waiting on the provider for ${humanDuration(Math.max(1, Math.round(elapsed / 1000)))}. Press Stop if it stays silent.`;
  }
  if (steps.length === 0 || elapsed === undefined) return 'Vinkius is planning the next steps';
  return `Vinkius has been working for ${humanDuration(elapsed)}`;
}

/** The run's envelope, in the cloud's spanMs words: while it runs, from the
 *  first step's birth to now (the gaps count, the model is thinking through
 *  them); once settled, to the last step's end. Steps born without a clock
 *  fall back to their reported durations, summed. */
function runSpanMs(steps: ProjectionStep[], nowMs?: number, live?: boolean): number | undefined {
  let minStart: number | undefined;
  let maxEnd: number | undefined;
  let fallbackSum = 0;
  let hasFallback = false;
  for (const step of steps) {
    const start = step.startedAtMs;
    const liveElapsed = live === true && step.status === 'active' && start !== undefined && nowMs !== undefined
      ? nowMs - start
      : undefined;
    const duration = step.durationMs ?? liveElapsed;
    if (start === undefined || duration === undefined) {
      if (duration !== undefined) {
        fallbackSum += duration;
        hasFallback = true;
      }
      continue;
    }
    const end = step.status === 'active' && step.durationMs === undefined
      ? Number.POSITIVE_INFINITY
      : start + duration;
    minStart = minStart === undefined || start < minStart ? start : minStart;
    maxEnd = maxEnd === undefined || end > maxEnd ? end : maxEnd;
  }
  if (minStart === undefined) return hasFallback ? fallbackSum : undefined;
  if (live === true || maxEnd === undefined || maxEnd === Number.POSITIVE_INFINITY) {
    return (nowMs ?? Date.now()) - minStart;
  }
  return maxEnd - minStart;
}

function runDurationLabel(context: TraceContext, steps: ProjectionStep[]): string {
  const span = runSpanMs(steps, context.nowMs, context.live);
  if (span === undefined) return '0s';
  return humanDuration(Math.max(1, Math.round(span / 1000)));
}

// ─── Rows ──────────────────────────────────────────────────────────────────

function drawSingle(host: HTMLElement, item: FlowItem, context: TraceContext, hasPrevIcon: boolean, hasNextIcon: boolean): void {
  const isIconRow = item.kind === 'row';
  const wrap = host.createDiv('vink-flow-seg');
  if (isIconRow) wrap.addClass('has-spine');
  if (hasPrevIcon || hasNextIcon) {
    const spine = wrap.createDiv('vink-spine');
    spine.setAttribute('data-prev', String(hasPrevIcon));
    spine.setAttribute('data-next', String(hasNextIcon));
  }
  const inner = wrap.createDiv('vink-flow-indent');
  indentFor(inner, item.step.depth);
  if (item.kind === 'thinking') drawThinkingRow(inner, item.step, context);
  else if (item.kind === 'decision') drawDecisionRow(inner, item.step, context);
  else if (item.kind === 'prose') drawProseRow(inner, item.step, context);
  else drawFlowRow(inner, item.step, item.note, context);
}

function drawFlowRow(host: HTMLElement, step: ProjectionStep, note: string | undefined, context: TraceContext): void {
  const row = host.createDiv('vink-row');
  row.setAttribute('data-slot', 'generation-row');
  row.setAttribute('data-status', step.status);
  row.setAttribute('title', rowTitle(step, context));
  const clock = stepClockLabel(step.startedAtMs);
  if (clock !== null) row.createDiv({ cls: 'vink-row-clock', text: clock, attr: { 'aria-hidden': 'true' } });
  const glyph = row.createDiv('vink-row-glyph');
  drawStatus(glyph, step);
  const body = bodyFor(row, step);
  if (note !== undefined) {
    body.createDiv({ cls: 'vink-row-note', text: note, attr: { 'data-slot': 'call-note' } });
  }
  const meta = rowMeta(step, context);
  if (meta !== null) {
    const metaEl = row.createDiv({ cls: 'vink-row-meta', text: meta, attr: { 'aria-hidden': 'true' } });
    if (step.status === 'active' && step.startedAtMs !== undefined) markClock(metaEl, step.startedAtMs);
  }
  row.addEventListener('click', () => openStepDetail(context, step));
}

function rowTitle(step: ProjectionStep, context: TraceContext): string {
  return context.live && step.intent !== undefined ? step.intent : step.title;
}

/** The row's text column: the dictionary's label, or the title plus the primary argument. */
function bodyFor(row: HTMLElement, step: ProjectionStep): HTMLElement {
  const body = row.createDiv('vink-row-body');
  const live = step.status === 'active' || step.status === 'awaiting-confirmation';
  const resolved = capabilityActionDictionary.resolve(step, live ? 'live' : 'past');
  const text = resolved ?? step.title;
  body.createDiv({ cls: labelClass(step.status), text, attr: { title: text } });
  if (resolved === null) {
    const primary = primaryArgument(step);
    if (primary !== null) body.createDiv({ cls: 'vink-row-primary', text: `“${primary}”`, attr: { title: primary } });
  }
  return body;
}

function labelClass(status: ProjectionStep['status']): string {
  if (status === 'active') return 'vink-row-label vink-sheen is-active';
  if (status === 'awaiting-confirmation') return 'vink-row-label is-awaiting';
  if (status === 'error') return 'vink-row-label is-error';
  if (status === 'rejected') return 'vink-row-label is-rejected';
  return 'vink-row-label is-complete';
}

function primaryArgument(step: ProjectionStep): string | null {
  if (!step.inputPreview) return null;
  try {
    const parsed: unknown = JSON.parse(step.inputPreview);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    const target = Object.fromEntries(
      Object.entries(parsed as Record<string, unknown>).filter(([key]) => key !== 'action'),
    );
    return firstReadableString(target);
  } catch {
    return null;
  }
}

const NUMBER_ONLY = /^[\d\s.,:+\-/]+$/;

function firstReadableString(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed && !NUMBER_ONLY.test(trimmed) ? trimmed : null;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = firstReadableString(entry);
      if (found) return found;
    }
    return null;
  }
  if (value !== null && typeof value === 'object') {
    for (const entry of Object.values(value)) {
      const found = firstReadableString(entry);
      if (found) return found;
    }
  }
  return null;
}

function rowMeta(step: ProjectionStep, context: TraceContext): string | null {
  if (step.status === 'active') {
    if (step.startedAtMs === undefined) return 'Running';
    return elapsedLabel(Math.max(0, context.nowMs - step.startedAtMs));
  }
  if (step.status === 'awaiting-confirmation') return 'Awaiting approval';
  if (step.status === 'error') return 'Failed';
  if (step.status === 'rejected') return 'Rejected';
  return step.durationMs !== undefined ? compactDuration(step.durationMs) : 'Completed';
}

/** The glyph beside a call: the comet while it works, the mark once done. */
function drawStatus(host: HTMLElement, step: ProjectionStep): void {
  const favicon = step.connectorFaviconUrl?.trim();
  const active = step.status === 'active' || step.status === 'awaiting-confirmation';
  if (favicon !== undefined && favicon !== '') {
    const orbit = host.createDiv('vink-orbit');
    if (active) orbit.addClass('is-active');
    if (step.status === 'awaiting-confirmation') orbit.addClass('is-awaiting');
    const img = orbit.createEl('img', { cls: 'vink-logo' });
    img.setAttribute('src', favicon);
    img.setAttribute('alt', '');
    img.setAttribute('aria-hidden', 'true');
    return;
  }
  if (active) {
    const orbit = host.createDiv('vink-orbit is-active');
    if (step.status === 'awaiting-confirmation') orbit.addClass('is-awaiting');
    setIcon(orbit, BRAND_ICON_NAME);
    return;
  }
  if (step.status === 'completed') {
    const plate = host.createDiv('vink-mark-plate is-complete');
    setIcon(plate, BRAND_ICON_NAME);
    return;
  }
  if (step.status === 'error') {
    const plate = host.createDiv('vink-mark-plate is-error');
    setIcon(plate, 'lucide-x');
    return;
  }
  if (step.status === 'rejected') {
    const plate = host.createDiv('vink-mark-plate is-rejected');
    setIcon(plate, 'lucide-x');
    return;
  }
  const plate = host.createDiv('vink-mark-plate is-idle');
  setIcon(plate, 'lucide-loader');
}

// ─── Thinking, decision and prose rows ─────────────────────────────────────

function drawThinkingRow(host: HTMLElement, step: ProjectionStep, context: TraceContext): void {
  const raw = (step.content ?? '').replace(/\s+/g, ' ');
  const active = step.status === 'active';
  const row = host.createDiv(active ? 'vink-think-row is-active' : 'vink-think-row');
  row.setAttribute('data-slot', 'generation-thinking');
  row.setAttribute('data-step-id', step.id);
  row.createDiv({
    cls: active ? 'vink-think-label vink-sheen' : 'vink-think-label',
    text: active ? 'Thinking…' : 'Thought',
  });
  if (active) {
    // The label, the tape and the clock are one line, as the cloud's
    // ThinkingTicker draws them; the tape's viewport masks both ends and the
    // text inside it slides under the mask.
    const viewport = row.createDiv('vink-think-tape');
    const tape = viewport.createDiv('vink-think-tape-text');
    const text = raw.length > TICKER_TAIL_CHARS ? `…${raw.slice(-TICKER_TAIL_CHARS)}` : raw.trimStart();
    tape.setText(text);
    if (text === '') viewport.setAttribute('data-empty', 'true');
    startTapeScroll(tape);
    context.dom?.tapes.push({ stepId: step.id, row, text: tape });
    const stalled = context.state.thinkingStallHeld(step.id, true, raw.length, context.nowMs);
    row.toggleAttribute('data-stalled', stalled);
    const spanMs = step.startedAtMs !== undefined ? Math.max(0, context.nowMs - step.startedAtMs) : 0;
    if (spanMs >= 1000) {
      const metaEl = row.createDiv({ cls: 'vink-row-meta', text: elapsedLabel(spanMs) });
      if (step.startedAtMs !== undefined) markClock(metaEl, step.startedAtMs);
    }
  } else {
    const duration = step.durationMs !== undefined ? compactDuration(step.durationMs) : '';
    if (duration !== '') row.createDiv({ cls: 'vink-row-meta', text: duration });
  }
  row.addEventListener('click', () => openThoughtDetail(context, step));
  row.setAttribute('title', active ? 'View the thought' : 'Show the thought');
}

/**
 * The tape's own rAF loop, eased like the cloud's ThinkingTicker: the newest
 * characters stay visible while the thought grows, and the loop cancels
 * itself once its row is torn down.
 */
const tapeLoops = new WeakMap<HTMLElement, number>();

function startTapeScroll(tape: HTMLElement): void {
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    positionTapeAtTail(tape);
    return;
  }
  let offset = 0;
  let last = performance.now();
  const frame = (now: number): void => {
    const viewport = tape.parentElement;
    if (viewport === null || !document.body.contains(tape)) {
      tape.style.removeProperty('transform');
      tapeLoops.delete(tape);
      return;
    }
    const dt = Math.min((now - last) / 1000, 0.1);
    last = now;
    const tail = Math.max(0, tape.scrollWidth - viewport.clientWidth);
    const diff = tail - offset;
    if (Math.abs(diff) < 0.5) offset = tail;
    else offset += diff * Math.min(1, dt * 5);
    tape.style.transform = `translateX(${-offset}px)`;
    tapeLoops.set(tape, window.requestAnimationFrame(frame));
  };
  tapeLoops.set(tape, window.requestAnimationFrame(frame));
}

function positionTapeAtTail(tape: HTMLElement): void {
  const viewport = tape.parentElement;
  if (viewport === null || viewport.clientWidth === 0) return;
  const tail = Math.max(0, tape.scrollWidth - viewport.clientWidth);
  tape.style.transform = `translateX(${-tail}px)`;
}

function drawDecisionRow(host: HTMLElement, step: ProjectionStep, context: TraceContext): void {
  const narration = step.outputPreview?.trim() ?? '';
  const { lead, rest } = narrationLead(narration === '' ? step.title : narration);
  const row = host.createDiv('vink-row vink-row--decision');
  row.setAttribute('data-status', step.status);
  setIcon(row.createDiv('vink-row-corner'), 'lucide-corner-down-right');
  const body = row.createDiv('vink-row-body vink-row--narration');
  const leadEl = body.createDiv({ text: lead });
  if (step.status === 'active') leadEl.addClass('vink-sheen');
  if (rest !== undefined) {
    const restEl = body.createDiv({ text: ` ${rest}` });
    restEl.addClass('vink-row-rest');
  }
  const duration = step.durationMs !== undefined ? compactDuration(step.durationMs) : '';
  if (duration !== '') row.createDiv({ cls: 'vink-row-meta', text: duration });
  row.addEventListener('click', () => openStepDetail(context, step));
}

function drawProseRow(host: HTMLElement, step: ProjectionStep, context: TraceContext): void {
  const content = step.content?.trim() ?? '';
  const row = host.createDiv('vink-row vink-row--prose');
  const body = row.createDiv('vink-prose');
  if (content === '') return;
  if (context.component !== undefined) {
    void MarkdownRenderer.render(context.app, content, body, '', context.component);
  } else {
    body.setText(content);
  }
}

// ─── Clusters ──────────────────────────────────────────────────────────────

function drawClusterBlock(host: HTMLElement, segment: Extract<FlowSegment, { kind: 'cluster' }>, context: TraceContext, hasPrevIcon: boolean, hasNextIcon: boolean): void {
  const items = segment.items;
  const first = items[0];
  const last = items[items.length - 1];
  if (first === undefined || last === undefined) return;
  const wrap = host.createDiv('vink-flow-seg has-spine');
  wrap.setAttribute('data-slot', 'generation-cluster');
  if (hasPrevIcon || hasNextIcon) {
    const spine = wrap.createDiv('vink-spine');
    spine.setAttribute('data-prev', String(hasPrevIcon));
    spine.setAttribute('data-next', String(hasNextIcon));
  }
  const lastStep = last.step;
  const clusterId = `cluster:${lastStep.id}`;
  const expanded = context.state.isClusterExpanded(clusterId);
  const indent = wrap.createDiv('vink-flow-indent');
  indentFor(indent, first.step.depth);
  const row = indent.createDiv('vink-row vink-row--cluster');
  row.setAttribute('data-status', lastStep.status);
  row.setAttribute('aria-expanded', String(expanded));
  row.setAttribute('aria-label', expanded ? 'Hide steps' : `Show all ${items.length} steps`);
  const clock = stepClockLabel(first.step.startedAtMs);
  if (clock !== null) row.createDiv({ cls: 'vink-row-clock', text: clock, attr: { 'aria-hidden': 'true' } });
  const glyph = row.createDiv('vink-row-glyph');
  drawStatus(glyph, lastStep);
  const shared = capabilityActionDictionary.resolve(lastStep, lastStep.status === 'active' || lastStep.status === 'awaiting-confirmation' ? 'live' : 'past');
  const summary = lastStep.status === 'completed' ? summarizeRepeatedSteps(items.map((item) => item.step)) : null;
  const label = summary ?? shared ?? lastStep.title;
  row.createDiv({ cls: `${labelClass(lastStep.status)} vink-row-growable`, text: label, attr: { title: label } });
  row.createDiv({ cls: 'vink-cluster-count', text: `×${items.length}` });
  const totalMs = items.reduce((sum, item) => sum + (item.step.durationMs ?? 0), 0);
  const meta = lastStep.status === 'completed' ? compactDuration(totalMs) : rowMeta(lastStep, context);
  if (meta !== null) {
    const metaEl = row.createDiv({ cls: 'vink-row-meta', text: meta });
    if (lastStep.status === 'active' && lastStep.startedAtMs !== undefined) markClock(metaEl, lastStep.startedAtMs);
  }
  const chevron = row.createDiv(`vink-cluster-chevron${expanded ? '' : ' is-collapsed'}`);
  setIcon(chevron, 'lucide-chevron-down');
  row.addEventListener('click', () => {
    context.state.toggleCluster(clusterId);
    context.onRedraw();
  });
  if (!expanded) return;
  const children = wrap.createDiv('vink-cluster-body');
  for (const item of items) {
    const line = children.createDiv('vink-flow-seg');
    const inner = line.createDiv('vink-flow-indent');
    indentFor(inner, item.step.depth);
    if (item.kind === 'row') drawFlowRow(inner, item.step, item.note, context);
  }
}

function indentFor(host: HTMLElement, depth: number | undefined): void {
  if (depth !== undefined && depth > 0) host.style.paddingLeft = `${depth * 14}px`;
}

// ─── Subagents ─────────────────────────────────────────────────────────────

interface SubagentView {
  entry: SubagentEntry;
  depth: number;
  actionCount: number;
  connectors: Array<{ name: string; faviconUrl?: string }>;
  now: SubagentNow;
  recent: ProjectionStep[];
}

type SubagentNow =
  | { kind: 'capability'; step: ProjectionStep; live: boolean }
  | { kind: 'thinking'; thought?: string }
  | { kind: 'starting' };

function subagentViews(projection: Projection): SubagentView[] {
  const ids = new Set(projection.subagents.map((entry) => entry.id));
  const childrenOf = new Map<string | undefined, SubagentEntry[]>();
  for (const entry of projection.subagents) {
    const parent = entry.parentSubagentId !== undefined && ids.has(entry.parentSubagentId)
      ? entry.parentSubagentId
      : undefined;
    const siblings = childrenOf.get(parent) ?? [];
    siblings.push(entry);
    childrenOf.set(parent, siblings);
  }
  const ordered: SubagentView[] = [];
  const visit = (parent: string | undefined, depth: number): void => {
    for (const entry of childrenOf.get(parent) ?? []) {
      const { actionCount, connectors } = subagentWorkSummary(entry);
      ordered.push({
        entry,
        depth,
        actionCount,
        connectors,
        now: entry.status === 'active' ? currentBeat(entry) : { kind: 'starting' },
        recent: entry.status === 'active'
          ? entry.steps.filter((step) => step.kind === 'capability').slice(-RECENT_ACTIONS)
          : [],
      });
      visit(entry.id, depth + 1);
    }
  };
  visit(undefined, 0);
  return ordered;
}

function currentBeat(entry: SubagentEntry): SubagentNow {
  let lastCapability: ProjectionStep | undefined;
  for (let index = entry.steps.length - 1; index >= 0; index -= 1) {
    const step = entry.steps[index];
    if (step === undefined || step.kind !== 'capability') continue;
    if (step.status === 'active' || step.status === 'awaiting-confirmation') {
      return { kind: 'capability', step, live: true };
    }
    lastCapability ??= step;
  }
  const deliberation = [...entry.steps].reverse().find((step) =>
    (step.kind === 'reasoning' || step.kind === 'planning') && step.status === 'active');
  if (deliberation !== undefined) {
    const raw = deliberateText(deliberation);
    const tail = raw.length > THOUGHT_TAIL_CHARS ? raw.slice(-THOUGHT_TAIL_CHARS) : raw;
    const thought = tail.replace(/\s+/g, ' ').trim();
    return { kind: 'thinking', ...(thought === '' ? {} : { thought }) };
  }
  if (lastCapability !== undefined) return { kind: 'capability', step: lastCapability, live: false };
  return { kind: 'starting' };
}

function deliberateText(step: ProjectionStep): string {
  return step.kind === 'reasoning' ? step.content ?? '' : '';
}

function drawSubagents(host: HTMLElement, context: TraceContext): void {
  const views = subagentViews(context.projection);
  if (views.length === 0) return;
  const segment = host.createDiv('vink-subagents');
  const working = views.filter((view) => view.entry.status === 'active').length;
  if (views.length > 1) {
    const header = segment.createDiv('vink-sub-header');
    const stack = header.createDiv('vink-avatar-stack');
    for (const view of views) {
      drawAvatar(stack.createDiv('vink-avatar-slot'), view.entry);
    }
    header.createDiv({
      cls: working > 0 ? 'vink-sub-label vink-sheen' : 'vink-sub-label',
      text: working > 0
        ? `Delegating to ${views.length} agents`
        : `Delegated to ${views.length} agents`,
    });
    if (working > 0) header.createDiv({ cls: 'vink-row-meta', text: `${working} working` });
  }
  const rows = segment.createDiv('vink-sub-rows');
  for (const view of views) drawSubagentRow(rows, view, context);
}

function drawSubagentRow(host: HTMLElement, view: SubagentView, context: TraceContext): void {
  const entry = view.entry;
  const active = entry.status === 'active';
  let line = host;
  if (view.depth > 0) {
    const nest = host.createDiv('vink-sub-nested');
    nest.style.paddingLeft = `${view.depth * 22}px`;
    nest.createDiv('vink-sub-corner');
    line = nest;
  }
  const row = line.createDiv('vink-sub-row');
  row.setAttribute('data-slot', 'subagent-row');
  row.setAttribute('data-status', entry.status);
  row.setAttribute('aria-label', `View ${entry.agent?.name ?? entry.goal} activity`);
  if (active) row.createDiv('vink-sub-sweep');
  if (active && context.state.rememberSubagent(entry)) row.createDiv('vink-settle-glow');
  row.addEventListener('click', () => openSubagentDetail(context, entry));
  const avatar = row.createDiv('vink-avatar');
  drawAvatar(avatar, entry);
  const body = row.createDiv('vink-sub-body');
  const titleRow = body.createDiv('vink-sub-title');
  const title = entry.agent !== undefined ? agentDisplayName(entry.agent.name) : 'SubAgent';
  titleRow.createDiv({ cls: active ? 'vink-sub-name is-active' : 'vink-sub-name', text: title });
  titleRow.createDiv({ cls: 'vink-sub-badge', text: entry.agent !== undefined ? 'Your agent' : (entry.role === 'orchestrator' ? 'Orchestrator' : 'Worker') });
  const tail = titleRow.createDiv('vink-sub-tail');
  drawConnectorTrail(tail, view.connectors);
  const clockMs = !active ? entry.durationMs : (entry.startedAt !== undefined ? Math.max(0, context.nowMs - entry.startedAt) : undefined);
  if (clockMs !== undefined && clockMs >= 1000) {
    const clockEl = tail.createDiv({ cls: 'vink-sub-clock', text: elapsedLabel(clockMs) });
    if (active && entry.startedAt !== undefined) markClock(clockEl, entry.startedAt);
  }
  const mark = tail.createDiv('vink-sub-mark');
  drawSubagentMark(mark, entry);
  const chevron = tail.createDiv('vink-sub-chevron');
  setIcon(chevron, 'lucide-chevron-right');
  const beatRow = body.createDiv('vink-sub-beat');
  drawSubagentLine(beatRow, view, context);
  if (view.actionCount > 0) {
    beatRow.createDiv({
      cls: 'vink-sub-actions',
      text: view.actionCount === 1 ? '1 action' : `${view.actionCount} actions`,
    });
  }
  if (active && view.recent.length > 0) drawAgentRail(beatRow, view.recent);
}

function drawAvatar(host: HTMLElement, entry: SubagentEntry): void {
  const slot = host.createDiv('vink-avatar-face');
  if (entry.agent !== undefined) {
    slot.addClass('has-agent');
    slot.style.setProperty('--agent-hue', String(agentHue(entry.agent.id)));
    slot.setText(agentInitials(entry.agent.name));
  } else {
    setIcon(slot, 'lucide-bot');
  }
  if (entry.status === 'completed' || entry.status === 'interrupted' || entry.status === 'failed') {
    const badge = host.createDiv(`vink-avatar-badge is-${entry.status === 'completed' ? 'done' : 'short'}`);
    if (entry.status === 'completed') setIcon(badge, 'lucide-check');
    else setIcon(badge, 'lucide-minus');
  }
}

function agentInitials(name: string): string {
  const parts = name.trim().split(/[\s_\-.]+/).filter(Boolean);
  if (parts.length === 0) return '?';
  const letters = parts.length === 1
    ? [parts[0]?.[0] ?? '']
    : [parts[0]?.[0] ?? '', parts[1]?.[0] ?? ''];
  return letters.join('').toUpperCase();
}

function agentDisplayName(name: string): string {
  const spaced = name.trim().replace(/[-_]+/g, ' ').replace(/\s+/g, ' ');
  return spaced !== '' ? spaced[0]!.toUpperCase() + spaced.slice(1) : name;
}

function agentHue(id: string): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < id.length; index += 1) {
    hash ^= id.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0) % 360;
}

function drawConnectorTrail(host: HTMLElement, connectors: ReadonlyArray<{ name: string; faviconUrl?: string }>): void {
  if (connectors.length === 0) return;
  const names = connectors.map((connector) => visibleConnectorName(connector.name) ?? connector.name);
  const trail = host.createDiv('vink-trail');
  trail.setAttribute('title', `Worked with ${names.join(', ')}`);
  connectors.forEach((connector, index) => {
    const chip = trail.createDiv('vink-trail-chip');
    chip.style.zIndex = String(connectors.length - index);
    const favicon = connector.faviconUrl?.trim();
    if (favicon !== undefined && favicon !== '') {
      const img = chip.createEl('img', { cls: 'vink-trail-logo' });
      img.setAttribute('src', favicon);
      img.setAttribute('alt', '');
    } else {
      const name = names[index] ?? connector.name;
      chip.setText(name.slice(0, 1).toUpperCase());
    }
  });
}

function visibleConnectorName(connectorName?: string): string | undefined {
  if (!connectorName) return undefined;
  if (connectorName === 'Vinkius Catalog') return undefined;
  if (connectorName === 'Browser' || connectorName === 'Playwright') return undefined;
  return connectorName;
}

function drawSubagentLine(host: HTMLElement, view: SubagentView, context: TraceContext): void {
  const now = view.now;
  if (now.kind === 'starting') {
    host.createDiv({ cls: 'vink-sub-now is-idle', text: 'Getting started' });
    return;
  }
  if (now.kind === 'thinking') {
    const line = host.createDiv('vink-sub-now is-thinking');
    line.createDiv({ cls: 'vink-sheen vink-sub-now-label', text: 'Thinking…' });
    if (now.thought !== undefined) {
      const tape = line.createDiv('vink-think-tape');
      const text = tape.createDiv({ cls: 'vink-think-tape-text', text: now.thought });
      context.dom?.beats.push({ subagentId: view.entry.id, text });
    }
    return;
  }
  const step = now.step;
  const actorName = step.connectorName;
  const line = host.createDiv('vink-sub-now');
  const label = capabilityActionDictionary.resolve(step, now.live ? 'live' : 'past')
    ?? (visibleConnectorName(actorName) !== undefined && actorName !== undefined ? `${actorName} · ${step.title}` : step.title);
  line.createDiv({ cls: now.live ? 'vink-sheen vink-sub-now-label' : 'vink-sub-now-label', text: sentenceCase(label), attr: { title: label } });
}

function sentenceCase(text: string): string {
  return text !== '' ? text[0]!.toLocaleUpperCase() + text.slice(1) : text;
}

/** The recent calls of a working subagent, on their own rail. */
function drawAgentRail(host: HTMLElement, steps: ProjectionStep[]): void {
  const rail = host.createDiv('vink-rail');
  for (const step of steps) {
    const line = rail.createDiv('vink-rail-line');
    const name = actorName(step);
    const chip = line.createDiv('vink-rail-chip');
    const favicon = step.connectorFaviconUrl?.trim();
    if (favicon !== undefined && favicon !== '') {
      const img = chip.createEl('img', { cls: 'vink-trail-logo' });
      img.setAttribute('src', favicon);
      img.setAttribute('alt', '');
    } else {
      chip.setText(name.slice(0, 1).toUpperCase());
    }
    const running = step.status === 'active' || step.status === 'awaiting-confirmation';
    const label = capabilityActionDictionary.resolve(step, running ? 'live' : 'past') ?? step.title;
    line.createDiv({ cls: running ? 'vink-rail-label vink-sheen' : 'vink-rail-label', text: sentenceCase(label) });
    if (step.status === 'completed') {
      const mark = line.createDiv('vink-rail-mark');
      setIcon(mark, 'lucide-check');
    } else if (step.status === 'error' || step.status === 'rejected') {
      const mark = line.createDiv('vink-rail-mark');
      setIcon(mark, 'lucide-minus');
    }
  }
}

function actorName(step: ProjectionStep): string {
  const connector = step.connectorName;
  if (connector === 'Browser' || connector === 'Playwright') return 'Vinkius';
  return connector ?? step.title;
}

function drawSubagentMark(host: HTMLElement, entry: SubagentEntry): void {
  if (entry.status === 'completed') setIcon(host, 'lucide-check');
  else if (entry.status === 'failed') setIcon(host, 'lucide-arrow-right');
  else if (entry.cause === 'user') setIcon(host, 'lucide-square');
  else setIcon(host, 'lucide-minus');
}

// ─── Detail panel ──────────────────────────────────────────────────────────

/**
 * One panel, opened over the session: the title sits in the panel's own head,
 * never twice; the backdrop and the X close it, the next row replaces it.
 */
function openDetailPanel(
  context: TraceContext,
  title: string,
  status: string,
  fill: (body: HTMLElement) => void,
): void {
  const host = context.overlayHost;
  const existing = host.querySelector<HTMLElement>(':scope > .vink-detail-overlay');
  if (existing !== null) existing.empty();
  const el = existing ?? host.createDiv('vink-detail-overlay');
  if (existing === null) {
    el.addEventListener('click', (event) => {
      if (event.target === el) el.remove();
    });
  }
  const close = (): void => el.remove();
  const panel = el.createDiv('vink-detail-panel');
  const head = panel.createDiv('vink-detail-head');
  head.createDiv({ cls: 'vink-detail-title', text: title });
  if (status !== '') head.createDiv({ cls: 'vink-detail-status', text: status });
  const dismiss = head.createDiv('vink-detail-close');
  setIcon(dismiss, 'lucide-x');
  dismiss.setAttribute('aria-label', 'Close detail');
  dismiss.addEventListener('click', close);
  fill(panel.createDiv('vink-detail-body'));
}

/** What a row carries: the call's own words, both sides, and its clock. */
function openStepDetail(context: TraceContext, step: ProjectionStep): void {
  if (step.kind === 'reasoning') {
    openThoughtDetail(context, step);
    return;
  }
  const live = step.status === 'active' || step.status === 'awaiting-confirmation';
  const title = capabilityActionDictionary.resolve(step, live ? 'live' : 'past') ?? step.title;
  openDetailPanel(context, title, stepStatusText(step.status), (body) => {
    const meta = body.createDiv('vink-detail-meta');
    const clock = stepClockLabel(step.startedAtMs);
    if (clock !== null) meta.createDiv({ text: `Started ${clock}` });
    if (step.durationMs !== undefined && step.durationMs >= 0) {
      meta.createDiv({ text: `Took ${elapsedLabel(step.durationMs)}` });
    }
    if (step.intent !== undefined && step.intent.trim() !== '') {
      body.createDiv({ cls: 'vink-detail-goal', text: step.intent.trim() });
    }
    if (step.inputPreview !== undefined && step.inputPreview.trim() !== '') {
      section(body, 'Input', codeBlock(step.inputPreview));
    }
    if (step.outputPreview !== undefined && step.outputPreview.trim() !== '') {
      section(body, 'Output', codeBlock(step.outputPreview));
    }
    if (step.content !== undefined && step.content.trim() !== '') {
      section(body, 'Text', codeBlock(step.content));
    }
  });
}

/** What a thought carries: the full text, under the cloud's "Thought" words.
 *  The engine titles its plumbing step "Reasoning"; the surface says Thought,
 *  as the cloud's thinking entry does, never the raw kind. */
function openThoughtDetail(context: TraceContext, step: ProjectionStep): void {
  const active = step.status === 'active';
  const duration = step.durationMs !== undefined ? compactDuration(step.durationMs) : '';
  openDetailPanel(context, active ? 'Thinking…' : 'Thought', duration, (body) => {
    const text = (step.content ?? '').trim();
    if (text === '') {
      body.createDiv({ cls: 'vink-detail-empty', text: active ? 'The thought is still forming.' : 'No thought text on this one.' });
      return;
    }
    const wrap = body.createDiv('vink-detail-section');
    wrap.createDiv({ cls: 'vink-detail-label', text: 'Thought' });
    wrap.createDiv({ cls: 'vink-detail-text', text });
  });
}

/** What a subagent row carries: goal, status, its calls, its result. */
function openSubagentDetail(context: TraceContext, entry: SubagentEntry): void {
  openDetailPanel(context, entry.agent?.name ?? 'SubAgent', stepStatusText(entry.status), (body) => {
    body.createDiv({ cls: 'vink-detail-goal', text: entry.goal });
    const { actionCount } = subagentWorkSummary(entry);
    if (actionCount > 0) {
      body.createDiv({ cls: 'vink-detail-goal', text: `${actionCount} ${actionCount === 1 ? 'action' : 'actions'}` });
    }
    const entries = entry.steps;
    if (entries.length === 0) {
      body.createDiv({ cls: 'vink-detail-empty', text: 'Waiting for the subagent to start…' });
    }
    for (const step of entries) {
      const row = body.createDiv('vink-detail-entry');
      row.createDiv({ cls: 'vink-detail-entry-label', text: displayStepTitle(step) });
      if (step.intent !== undefined && step.intent.trim() !== '') {
        row.createDiv({ cls: 'vink-detail-entry-note', text: step.intent.trim() });
      }
      const meta: string[] = [];
      const clock = stepClockLabel(step.startedAtMs);
      if (clock !== null) meta.push(clock);
      if (step.durationMs !== undefined && step.durationMs >= 0) meta.push(elapsedLabel(step.durationMs));
      meta.push(stepStatusText(step.status));
      row.createDiv({ cls: 'vink-detail-entry-meta', text: meta.join(' · ') });
      if (step.outputPreview !== undefined && step.outputPreview.trim() !== '') {
        section(row, 'Output', codeBlock(step.outputPreview));
      }
    }
    if (entry.content.trim() !== '') {
      section(body, 'Result', codeBlock(entry.content));
    }
  });
}

function stepStatusText(status: string): string {
  if (status === 'active') return 'Running';
  if (status === 'awaiting-confirmation') return 'Awaiting approval';
  if (status === 'error') return 'Failed';
  if (status === 'rejected') return 'Rejected';
  return 'Completed';
}

/** The step's own words, with the engine's plumbing titles translated: a
 *  thought is a Thought, never a raw "reasoning". */
function displayStepTitle(step: ProjectionStep): string {
  if (step.kind === 'reasoning') return step.status === 'active' ? 'Thinking…' : 'Thought';
  return step.title;
}

function section(host: HTMLElement, title: string, child: HTMLElement): void {
  const wrap = host.createDiv('vink-detail-section');
  wrap.createDiv({ cls: 'vink-detail-label', text: title });
  wrap.appendChild(child);
}

function codeBlock(text: string): HTMLElement {
  const pre = createEl('pre');
  pre.addClass('vink-detail-code');
  pre.setText(text);
  return pre;
}