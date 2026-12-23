/**
 * THE RENDERER: the plugin's drawing half of the A2UI contract.
 *
 * One delivered message list becomes one live surface:
 *   buildSurface(messages)   the document and its repair rounds (model.ts),
 *   SurfaceBinder           resolves {"@path"} / {"@call"}, owns the two-way
 *                           write, notifies only the paths that changed,
 *   this file               draws every component — domain blocks project
 *                           their records through the binding layer (the same
 *                           code the runtime runs), primitives draw resolved
 *                           props, controls write the data model and their
 *                           neighbours re-draw.
 *
 * CONTRACT SOURCES (evidence):
 * - the Vinkius web app: blockProps strips
 *   the binder's keys, canonicalInput normalizes computed records/URLs/
 *   numbers, project() re-materializes a LIVE source with the filters'
 *   current values; an empty projection draws the No Matches state.
 * - the Vinkius web app: ButtonView —
 *   openUrl as a literal is a native anchor; anything else dispatches its
 *   event with the bound context resolved at the moment of the click; the
 *   acknowledgement ("sent") shows for 1600 ms. A control is active only
 *   when its value prop is bound.
 */

import { MarkdownRenderer, type App, type Component } from 'obsidian';
import { hasLucide, lucide } from '../views/icons';
import {
  buildSurface,
  childRefs,
  isRecord,
  promptFollowUpText,
  PROMPT_EVENT,
  type SurfaceDocument,
  SurfaceBinder,
  isSafeLink,
  isSafeImageSrc,
  type A2uiComponent,
} from './model';
import { REFRESH_FUNCTION } from './functions';
import { DOMAIN_RENDERERS, type DomainContext } from './domain';
import { blockProps, canonicalInput, projectDomain } from './domain/project';
import { type RefreshClient, RefreshRunner } from './refresh';
import { searchOpenImages } from './open-images';
import type { GalleryImage } from './canonical/gallery';
import { textValue } from './text';

/** The Rich Canvas primitive each domain component maps to — the catalog's
 * `x-vinkius-block` annotation (the Vinkius web app). */
const COMPONENT_BLOCKS: Readonly<Record<string, string>> = {
  Stats: 'stats',
  KeyValue: 'keyValue',
  Table: 'table',
  Chart: 'chart',
  Map: 'map',
  Timeline: 'timeline',
  Calendar: 'calendar',
  Steps: 'steps',
  Progress: 'progress',
  Code: 'code',
  CodePlayground: 'code-playground',
  References: 'references',
  Gallery: 'gallery',
  Quiz: 'quiz',
  DecisionTree: 'decision-tree',
  Flashcards: 'flashcards',
};

/** The numbers a delivered answer formats in: the binding layer reads every
 * value in en-US, so a surface never carries two number dialects. */
const LOCALE = 'en-US';

/** How long a button's "sent" acknowledgment stays before it accepts actions again. */
const ACK_MS = 1600;

/** The chat's follow-up channel: a prompt sends the next user message, an
 * openUrl opens outside the note. A surface that carries no actions renders
 * its controls disabled. */
export interface SurfaceActions {
  onPrompt(text: string): void;
  onOpen(url: string): void;
  /** The map's name-to-place and route lookups, when the host ships them; a
   * surface without them draws its geography the model supplied, no more. */
  readonly geo?: import('./domain/types').GeoServices;
}

/**
 * Renders one A2UI fence into `host`, replacing whatever the host holds.
 * A refresh-capable surface also takes the client the `refresh` call runs on.
 */
export function renderA2ui(host: HTMLElement, messagesJson: string, actions: SurfaceActions, app: App, markdownHost?: Component, refreshClient?: RefreshClient): void {
  // A re-render over the same host disposes the previous surface's watchers
  // first: one live renderer per host, never a leak of past answers.
  activeRenderers.get(host)?.dispose();
  const repair = buildSurface(messagesJson, isRenderable);
  const renderer = new SurfaceRenderer(host, buildBinder(repair, refreshClient), repair.document ?? emptyDocument(), actions, app, markdownHost);
  activeRenderers.set(host, renderer);
  renderer.mount();
}

const activeRenderers = new WeakMap<HTMLElement, SurfaceRenderer>();

function emptyDocument(): SurfaceDocument {
  return { components: new Map(), rootId: null, data: {} };
}

function buildBinder(repair: ReturnType<typeof buildSurface>, refreshClient: RefreshClient | undefined): SurfaceBinder {
  const runner = refreshClient === undefined ? null : new RefreshRunner(refreshClient);
  // The refresh hook answers with the document's recorded results, so it needs
  // the binder itself; it reads it only when a prop resolves, after the
  // assignment below.
  let binderRef: SurfaceBinder | null = null;
  const binder = new SurfaceBinder(repair.document ?? emptyDocument(), {
    hostFunction: runner === null ? undefined : (name, args) => runRefresh(runner, () => binderRef, name, args),
  });
  binderRef = binder;
  return binder;
}

/**
 * The `refresh(source, args)` host call: the recorded result settles it while
 * the arguments still match it; otherwise the read-only capability re-runs on
 * the runtime (debounced, cached). The resolved data becomes the prop's value
 * when the promise settles and the component re-draws. Only the nested args
 * travel to the runtime: `source` routes, it is not an override, and the wire
 * body carries it once, at the top.
 */
function runRefresh(runner: RefreshRunner, binderRef: () => SurfaceBinder | null, name: string, args: Record<string, unknown>): unknown {
  if (name !== REFRESH_FUNCTION) return undefined;
  const source = typeof args.source === 'string' ? args.source.trim() : '';
  const recorded = binderRef()?.refreshResults()[source];
  const overrides = isRecord(args['args']) ? args['args'] : {};
  return runner.execute(source, overrides, recorded).then((outcome) => outcome.data);
}

/** A component this renderer draws: a domain block, or a primitive in the
 * catalog's vocabulary. Anything else is dropped so the surface rebuilds
 * around it (the repair rounds in model.ts). */
function isRenderable(component: A2uiComponent): boolean {
  const name = component.component;
  return COMPONENT_BLOCKS[name] !== undefined || PRIMITIVE_RENDERERS[name] !== undefined;
}

/**
 * One surface: a stable cell per component, one subscription per set of paths
 * a component reads. A control's write flows through the binder, which
 * notifies exactly the components that read the written path; those cells
 * re-draw and their children rebuild around the new values.
 */
export class SurfaceRenderer {
  private readonly cells = new Map<string, HTMLElement>();
  private readonly watchers = new Map<string, () => void>();
  /** Redraws queued by a promise settling, coalesced per component. */
  private readonly scheduled = new Set<string>();
  private readonly timers = new Set<number>();
  /** Per component and source, the last settled value: re-resolving the same
   * value re-draws nothing, so a refresh never repaints itself in a loop. */
  private readonly settleMemo = new Map<string, string>();
  /** The components whose paint is in flight: a recorded settle arrives with
   * the paint itself and never needs a redraw of its own. */
  private readonly painting = new Set<string>();
  /** The component writing now: its own cell keeps the node the control typed
   * into, so the input keeps focus while the model writes. */
  private writingId: string | null = null;
  /** Ids on the draw stack: one component never draws inside its own cell. */
  private readonly drawing = new Set<string>();
  /** Per component, the open photos settled for its query: a Media whose own
   * photos failed (or that never carried any) draws them once, and the
   * second settle of the same set repaints nothing. */
  private readonly openPhotos = new Map<string, string[]>();
  /** Teardowns a stateful renderer registers (a live map, an open handle);
   * dispose() runs them, so a re-draw over the same host frees them. */
  private readonly cleanups = new Set<() => void>();

  constructor(
    private readonly host: HTMLElement,
    private readonly binder: SurfaceBinder,
    private readonly document: SurfaceDocument,
    public readonly actions: SurfaceActions,
    public readonly app: App,
    public readonly markdownHost: Component | undefined,
  ) {}

  /** The data model the surface reads and writes (the host debugs and tests
   * through it; controls write through the binder, never around it). */
  get model(): Readonly<Record<string, unknown>> {
    return this.binder.model;
  }

  /** Draws the whole surface. */
  mount(): void {
    this.host.empty();
    this.host.addClass('a2ui-surface');
    const rootId = this.document.rootId;
    if (rootId === null) {
      this.host.createDiv({ text: 'Surface could not be displayed.', cls: 'a2ui-fallback' });
      return;
    }
    this.drawChild(this.host, rootId);
  }

  /** Releases every subscription (the host re-renders over the same element). */
  dispose(): void {
    for (const off of this.watchers.values()) off();
    this.watchers.clear();
    this.cells.clear();
    for (const timer of this.timers) window.clearTimeout(timer);
    this.timers.clear();
    this.scheduled.clear();
    this.settleMemo.clear();
    this.painting.clear();
    this.openPhotos.clear();
    // A stateful renderer's native handles (a live map) free here, once, on
    // the re-draw: the map stops fetching tiles and drops its listeners.
    for (const cleanup of this.cleanups) cleanup();
    this.cleanups.clear();
  }

  /** Registers a teardown dispose() runs (a map's remove(), an open handle). */
  registerCleanup(dispose: () => void): void {
    this.cleanups.add(dispose);
  }

  /** One child id into its own cell inside `parent`. */
  drawChild(parent: HTMLElement, id: string): void {
    const component = this.document.components.get(id);
    if (component === undefined || this.drawing.has(id)) return;
    this.drawing.add(id);
    try {
      const cell = parent.createDiv('a2ui-cell');
      this.cells.set(id, cell);
      applyAccessibility(cell, component);
      this.paint(cell, component);
      this.watch(cell, component);
    } finally {
      this.drawing.delete(id);
    }
  }

  /** One component's DOM inside its cell. */
  private paint(cell: HTMLElement, component: A2uiComponent): void {
    // The resolve's onResolved hook re-draws this component when a hosted
    // refresh settles with a NEW value (a recorded settle arrives with the
    // paint itself; a stable re-resolve repaints nothing).
    this.painting.add(component.id);
    const resolved = this.binder.resolve(component, '/', (value, args) => this.noteRefresh(component.id, args, value)) as Record<string, unknown>;
    this.painting.delete(component.id);
    const blockName = COMPONENT_BLOCKS[component.component];
    if (blockName !== undefined) {
      this.paintDomain(cell, component, resolved, blockName);
      return;
    }
    const renderer = PRIMITIVE_RENDERERS[component.component];
    if (renderer !== undefined) renderer(cell, this, component, resolved);
  }

  /** The redraw a hosted refresh settles into: once per distinct value, per
   * component and source. This is the law that ends the repaint loop: after
   * the first settle the memo holds the value, and every later resolve of the
   * same data changes nothing. */
  private noteRefresh(id: string, args: unknown, value: unknown): void {
    if (this.painting.has(id)) return;
    const source = isRecord(args) && typeof args.source === 'string' ? args.source : '';
    const key = JSON.stringify([id, source]);
    const serialized = JSON.stringify(value === undefined ? null : value);
    if (this.settleMemo.get(key) === serialized) return;
    this.settleMemo.set(key, serialized);
    this.schedule(id);
  }

  /** The projection a domain component reads: a LIVE component re-projected
   * from its shipped records with the filters' current values; an inline one
   * narrowed by them (the same code the runtime runs, domain/project.ts). */
  private paintDomain(cell: HTMLElement, component: A2uiComponent, resolved: Record<string, unknown>, blockName: string): void {
    const renderer = DOMAIN_RENDERERS[blockName];
    if (renderer === undefined) return;
    const record = canonicalInput(blockName, blockProps(resolved), LOCALE);
    const projection = projectDomain(blockName, record, resolved.filters, this.binder.liveSources());
    if (projection.empty) {
      cell.createDiv({ text: 'No matches.', cls: 'a2ui-empty' });
      return;
    }
    const block = renderer.coerce({ type: blockName, ...projection.record });
    if (block === null) return;
    renderer.render(cell, block, this.domainContext(component, resolved));
  }

  /** The interaction a domain component reads: the selection it writes (only
   * when its select prop is bound), the point's follow-up, ask and open. */
  private domainContext(component: A2uiComponent, resolved: Record<string, unknown>): DomainContext {
    const select = this.binder.bind(component, 'select');
    const pointPrompt = textValue(resolved.pointPrompt).trim();
    return {
      ask: (text) => this.actions.onPrompt(text),
      open: (url) => this.actions.onOpen(url),
      select: select.bound ? (value) => select.set(value) : null,
      selected: textValue(resolved.select),
      pointPrompt,
      geo: this.actions.geo,
      onDispose: (dispose) => this.registerCleanup(dispose),
    };
  }

  /** Re-draws one component after its data changed, coalescing a burst. */
  private schedule(id: string): void {
    if (this.scheduled.has(id)) return;
    this.scheduled.add(id);
    const timer = window.setTimeout(() => {
      this.timers.delete(timer);
      this.scheduled.delete(id);
      this.redraw(id);
    }, 0);
    this.timers.add(timer);
  }

  private redraw(id: string): void {
    const component = this.document.components.get(id);
    const cell = this.cells.get(id);
    if (component === undefined || cell === undefined || !cell.isConnected) return;
    cell.empty();
    this.paint(cell, component);
    this.watch(cell, component);
  }

  /** Subscribes the component's cell to the paths it reads (model.ts watch). */
  private watch(cell: HTMLElement, component: A2uiComponent): void {
    const previous = this.watchers.get(component.id);
    if (previous !== undefined) previous();
    const off = this.binder.watch(component, () => {
      if (!cell.isConnected) return;
      if (this.writingId === component.id) return;
      cell.empty();
      this.paint(cell, component);
      this.watch(cell, component);
    });
    this.watchers.set(component.id, off);
  }

  /** A value through the binder (a control's context, a bound field). */
  resolveValue(value: unknown): unknown {
    return this.binder.resolve(value);
  }

  /** A prop's two-way binding: set() writes its path when bound. */
  bind(component: A2uiComponent, prop: string): { bound: boolean; value: unknown; set(value: unknown): void } {
    return this.binder.bind(component, prop);
  }

  /** The component writing now, while its write runs: its own cell keeps the
   * node the control typed into (a re-draw there would detach the focused
   * input between keystrokes). Neighbours still re-draw. */
  setWriting(id: string | null): void {
    this.writingId = id;
  }

  /** The "sent" acknowledgment a Button shows after an action: it stands for
   * its window and ignores clicks, tracked by the renderer so dispose ends it
   * with the surface (1600 ms, the shipped controller's law). */
  acknowledge(button: HTMLButtonElement): void {
    const original = Array.from(button.childNodes);
    button.textContent = 'Sent';
    button.disabled = true;
    const timer = window.setTimeout(() => {
      this.timers.delete(timer);
      button.replaceChildren(...original);
      button.disabled = false;
    }, ACK_MS);
    this.timers.add(timer);
  }

  /** A Media's open photos, settled for its query: the first settle draws
   * them into the frame (one re-draw); later settles of the same search
   * change nothing, so the draw never loops on its own result. */
  openPhotosSettled(component: A2uiComponent, images: readonly GalleryImage[]): void {
    if (this.openPhotos.has(component.id)) return;
    this.openPhotos.set(component.id, images.map((image) => image.full ?? image.url));
    this.schedule(component.id);
  }

  /** The open photos a Media already drew, when its search settled. */
  openPhotosOf(component: A2uiComponent): string[] | undefined {
    return this.openPhotos.get(component.id);
  }

  /** Children of a component, in order. */
  childrenOf(component: A2uiComponent): string[] {
    return childRefs(component);
  }

  /** The child component a ref points at (layout rules query the type). */
  componentAt(id: string): A2uiComponent | undefined {
    return this.document.components.get(id);
  }
}

/** The accessibility the model declares (a string, or a record with a label)
 * on the cell it wraps. */
function applyAccessibility(cell: HTMLElement, component: A2uiComponent): void {
  const accessibility = component.accessibility;
  const label = typeof accessibility === 'string'
    ? accessibility
    : isRecord(accessibility) && typeof accessibility['label'] === 'string'
      ? accessibility['label']
      : '';
  if (label !== '') cell.setAttribute('aria-label', label);
}

// ── The primitives ─────────────────────────────────────────────────────────

type PrimitiveRenderer = (cell: HTMLElement, renderer: SurfaceRenderer, component: A2uiComponent, props: Record<string, unknown>) => void;

/** Every primitive the catalog declares that this file draws. The domain
 * blocks (the 16 with an `x-vinkius-block` annotation) draw through
 * DOMAIN_RENDERERS, not here. Components in none of the two lists are
 * dropped by the repair rounds, never half-drawn. */
const PRIMITIVE_RENDERERS: Readonly<Record<string, PrimitiveRenderer>> = {
  Row: (cell, renderer, component) => {
    const refs = renderer.childrenOf(component);
    // A strip of KPI tiles standardizes to a grid of EQUAL columns, one
    // tile per metric: content-width flex tiles read as a ragged row
    // (product law).
    if (refs.length > 1 && refs.every((id) => renderer.componentAt(id)?.component === 'Metric')) {
      const grid = cell.createDiv('a2ui-row a2ui-row-metric');
      // Equal KPI columns, the same ceiling law as drawGrid (1-6 tracks).
      grid.style.gridTemplateColumns = `repeat(${Math.max(1, Math.min(6, refs.length))}, minmax(0, 1fr))`;
      for (const ref of refs) renderer.drawChild(grid, ref);
      return;
    }
    // A row of Buttons is the action strip: it lands on the right (user
    // product law (decision 9)). The modifier
    // class picks the alignment arm in a2ui-layout.css. A row that mixes
    // buttons with other components keeps the base arm.
    if (refs.length > 0 && refs.every((id) => renderer.componentAt(id)?.component === 'Button')) {
      containers(cell, 'a2ui-row a2ui-row-actions', renderer, component);
      return;
    }
    containers(cell, 'a2ui-row', renderer, component);
  },
  Column: (cell, renderer, component) => containers(cell, 'a2ui-column', renderer, component),
  List: (cell, renderer, component) => containers(cell, 'a2ui-list', renderer, component),
  Modal: drawModal,
  Grid: drawGrid,
  Card: drawCard,
  Tabs: drawTabs,
  Accordion: drawAccordion,
  Divider: (cell) => { cell.createEl('hr', { cls: 'a2ui-divider' }); },
  Text: drawText,
  Image: drawImage,
  Icon: drawIcon,
  Badge: (cell, _renderer, _component, props) => { cell.createSpan({ text: textValue(props.label ?? props.text), cls: 'a2ui-badge' }); },
  Callout: drawCallout,
  Tags: drawTags,
  Metric: drawMetric,
  Avatar: (cell, _renderer, _component, props) => {
    const initials = textValue(props.name).trim().slice(0, 2).toUpperCase() || '·';
    cell.createSpan({ text: initials, cls: 'a2ui-avatar' });
  },
  JsonView: drawJson,
  Log: drawLog,
  Comparison: drawComparison,
  ActivityFeed: drawActivityFeed,
  Media: drawMedia,
  Rating: drawRating,
  Price: drawPrice,
  Quantity: (cell, _renderer, _component, props) => {
    const box = cell.createSpan('a2ui-quantity');
    const label = textValue(props.label);
    if (label !== '') box.createSpan({ text: label, cls: 'a2ui-quantity-label' });
    box.createSpan({ text: textValue(props.value), cls: 'a2ui-quantity-value' });
  },
  Timer: (cell, _renderer, _component, props) => {
    const box = cell.createSpan('a2ui-timer');
    const label = textValue(props.label);
    if (label !== '') box.createSpan({ text: label, cls: 'a2ui-timer-label' });
    const minutes = numberProp(props.minutes);
    const seconds = numberProp(props.seconds);
    if (minutes === undefined && seconds === undefined) return;
    const total = (minutes ?? 0) * 60 + (seconds ?? 0);
    box.createSpan({ text: `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`, cls: 'a2ui-timer-value' });
  },
  Compute: (cell, _renderer, _component, props) => {
    if (props.value === undefined) return;
    cell.createSpan({ text: textValue(props.value), cls: 'a2ui-text' });
  },
  Button: drawButton,
  TextField: drawTextField,
  CheckBox: drawCheckBox,
  ChoicePicker: drawChoicePicker,
  Slider: (cell, renderer, component, props) => drawSlider(cell, renderer, component, props, 1),
  RangeSlider: (cell, renderer, component, props) => drawSlider(cell, renderer, component, props, 2),
  DateTimeInput: (cell, renderer, component, props) => drawDateInput(cell, renderer, component, props, 'date'),
  DateRangePicker: (cell, renderer, component, props) => drawDateInput(cell, renderer, component, props, 'range'),
  SegmentedControl: drawSegmentedControl,
  Switch: drawSwitch,
  Select: drawSelect,
  Stepper: drawStepper,
};

/** A layout container: a classed box that draws each child into itself. */
function containers(cell: HTMLElement, className: string, renderer: SurfaceRenderer, component: A2uiComponent): void {
  const box = cell.createDiv(className);
  for (const ref of renderer.childrenOf(component)) renderer.drawChild(box, ref);
}

function drawGrid(cell: HTMLElement, renderer: SurfaceRenderer, component: A2uiComponent, props: Record<string, unknown>): void {
  const grid = cell.createDiv('a2ui-grid');
  const columns = numberProp(props.columns) ?? 2;
  grid.style.gridTemplateColumns = `repeat(${Math.max(1, Math.min(6, columns))}, minmax(0, 1fr))`;
  for (const ref of renderer.childrenOf(component)) renderer.drawChild(grid, ref);
}

function drawCard(cell: HTMLElement, renderer: SurfaceRenderer, component: A2uiComponent, props: Record<string, unknown>): void {
  const card = cell.createDiv('a2ui-card');
  const title = textValue(props.title);
  const subtitle = textValue(props.subtitle);
  if (title !== '' || subtitle !== '') {
    const header = card.createDiv('a2ui-card-header');
    if (title !== '') header.createEl('strong', { text: title });
    if (subtitle !== '') header.createDiv({ text: subtitle, cls: 'a2ui-card-subtitle' });
  }
  const body = card.createDiv('a2ui-card-body');
  for (const ref of renderer.childrenOf(component)) renderer.drawChild(body, ref);
}

/** Tabs: the model's tab list names each panel; clicking a tab shows it. */
function drawTabs(cell: HTMLElement, renderer: SurfaceRenderer, component: A2uiComponent, props: Record<string, unknown>): void {
  const tabs = Array.isArray(props.tabs) ? (props.tabs as Record<string, unknown>[]) : [];
  if (tabs.length === 0) {
    for (const ref of renderer.childrenOf(component)) renderer.drawChild(cell, ref);
    return;
  }
  const wrap = cell.createDiv('a2ui-tabs');
  const bar = wrap.createDiv('a2ui-tabs-bar');
  const panels = wrap.createDiv('a2ui-tabs-panels');
  const children: (string | null)[] = [];
  let active = 0;
  const paint = (): void => {
    for (const [index, node] of Array.from(bar.children).entries()) {
      const button = node as HTMLElement;
      toggleClass(button, 'is-active', index === active);
      button.setAttribute('aria-pressed', String(index === active));
    }
    for (const [index, node] of Array.from(panels.children).entries()) {
      (node as HTMLElement).style.display = index === active ? '' : 'none';
    }
  };
  tabs.forEach((tab, index) => {
    children.push(typeof tab.child === 'string' ? tab.child : null);
    bar.createEl('button', { text: textValue(tab.title) || 'Tab', cls: 'a2ui-tabs-tab' })
      .addEventListener('click', () => { active = index; paint(); });
    panels.createDiv('a2ui-tab-panel');
  });
  children.forEach((child, index) => {
    if (child !== null) renderer.drawChild(panels.children[index] as HTMLElement, child);
  });
  paint();
}

function drawAccordion(cell: HTMLElement, renderer: SurfaceRenderer, component: A2uiComponent, props: Record<string, unknown>): void {
  const details = cell.createEl('details', { cls: 'a2ui-accordion' });
  details.createEl('summary', { text: textValue(props.title) || 'More' });
  const body = details.createDiv('a2ui-accordion-body');
  for (const ref of renderer.childrenOf(component)) renderer.drawChild(body, ref);
}

function drawText(cell: HTMLElement, renderer: SurfaceRenderer, _component: A2uiComponent, props: Record<string, unknown>): void {
  const text = textValue(props.text);
  const box = cell.createDiv('a2ui-text');
  if (renderer.markdownHost !== undefined) {
    void MarkdownRenderer.render(renderer.app, text, box, '', renderer.markdownHost);
  } else {
    box.setText(text);
  }
}

/** A gold image: a missing or foreign src renders nothing, and a photo that
 * fails to load drops its frame (the web app ImageView: `if (!src || failed) return null`). */
function drawImage(cell: HTMLElement, _renderer: SurfaceRenderer, _component: A2uiComponent, props: Record<string, unknown>): void {
  const src = textValue(props.url ?? props.src).trim();
  if (src === '' || !isSafeImageSrc(src)) return;
  const box = cell.createDiv('a2ui-image');
  const img = box.createEl('img', { attr: { src, alt: textValue(props.description ?? props.alt) } });
  img.addEventListener('error', () => box.remove());
}

/** An icon from the VERIFIED set only (views/icons carries the plugin's own
 * draft paths). A name it does not carry reads as its word, never a fabricated glyph. */
function drawIcon(cell: HTMLElement, _renderer: SurfaceRenderer, _component: A2uiComponent, props: Record<string, unknown>): void {
  const name = textValue(props.name ?? props.icon);
  if (name === '') return;
  const box = cell.createSpan('a2ui-icon');
  if (hasLucide(name)) box.replaceChildren(lucide(name, numberProp(props.size) ?? 16));
  else box.setText(name);
}

function drawCallout(cell: HTMLElement, renderer: SurfaceRenderer, component: A2uiComponent, props: Record<string, unknown>): void {
  const tone = textValue(props.tone) || 'info';
  const box = cell.createDiv(`a2ui-callout is-${tone}`);
  const title = textValue(props.title);
  if (title !== '') box.createEl('strong', { text: title });
  const body = box.createDiv('a2ui-callout-body');
  for (const ref of renderer.childrenOf(component)) renderer.drawChild(body, ref);
}

function drawTags(cell: HTMLElement, _renderer: SurfaceRenderer, _component: A2uiComponent, props: Record<string, unknown>): void {
  const tags = Array.isArray(props.tags) ? props.tags : Array.isArray(props.items) ? props.items : [];
  const box = cell.createDiv('a2ui-tags');
  for (const tag of tags) {
    const label = isRecord(tag) ? textValue(tag.label ?? tag.text) : textValue(tag);
    if (label !== '') box.createSpan({ text: label, cls: 'a2ui-tag' });
  }
}

function drawMetric(cell: HTMLElement, renderer: SurfaceRenderer, _component: A2uiComponent, props: Record<string, unknown>): void {
  const box = cell.createDiv('a2ui-metric');
  const label = textValue(props.label);
  if (label !== '') box.createDiv({ text: label, cls: 'a2ui-metric-label' });
  box.createDiv({ text: textValue(props.value), cls: 'a2ui-metric-value' });
  const hint = textValue(props.hint);
  if (hint !== '') box.createDiv({ text: hint, cls: 'a2ui-metric-hint' });
  const prompt = textValue(props.prompt);
  if (prompt === '') return;
  const trigger = box.createEl('button', { text: 'Ask', cls: 'a2ui-metric-ask' });
  trigger.addEventListener('click', () => {
    const text = fillTemplate(prompt, props);
    if (text !== '') renderer.actions.onPrompt(text);
  });
}

function drawJson(cell: HTMLElement, _renderer: SurfaceRenderer, _component: A2uiComponent, props: Record<string, unknown>): void {
  const payload = props.value ?? props.data ?? props.entries ?? props.lines;
  const text = typeof payload === 'string' ? payload : JSON.stringify(payload ?? {}, null, 2);
  cell.createEl('pre', { cls: 'a2ui-code' }).createEl('code', { text });
}

function drawLog(cell: HTMLElement, _renderer: SurfaceRenderer, _component: A2uiComponent, props: Record<string, unknown>): void {
  const title = textValue(props.title);
  const lines = Array.isArray(props.lines) ? (props.lines as Record<string, unknown>[]) : [];
  const box = cell.createDiv('a2ui-log');
  if (title !== '') box.createDiv({ text: title, cls: 'a2ui-log-title' });
  const pre = box.createEl('pre', { cls: 'a2ui-code' });
  if (lines.length === 0) {
    pre.setText(textValue(props.value));
    return;
  }
  for (const line of lines) {
    const row = pre.createDiv('a2ui-log-line');
    if (textValue(line.time) !== '') row.createSpan({ text: textValue(line.time), cls: 'a2ui-log-time' });
    if (textValue(line.level) !== '') row.createSpan({ text: textValue(line.level), cls: `a2ui-log-level is-${textValue(line.level)}` });
    row.createSpan({ text: textValue(line.message ?? line.text), cls: 'a2ui-log-message' });
  }
}

function drawComparison(cell: HTMLElement, renderer: SurfaceRenderer, _component: A2uiComponent, props: Record<string, unknown>): void {
  const options = Array.isArray(props.options) ? (props.options as Record<string, unknown>[]) : [];
  const rows = Array.isArray(props.rows) ? (props.rows as Record<string, unknown>[]) : [];
  const table = cell.createEl('table', { cls: 'a2ui-table a2ui-comparison' });
  const head = table.createEl('thead').createEl('tr');
  head.createEl('th');
  for (const option of options) {
    const th = head.createEl('th', { text: textValue(option.name) });
    if (option.recommended === true) th.addClass('is-recommended');
  }
  const body = table.createEl('tbody');
  for (const row of rows) {
    const tr = body.createEl('tr');
    tr.createEl('th', { text: textValue(row.label) }).setAttribute('scope', 'row');
    const values = Array.isArray(row.values) ? (row.values as unknown[]) : [];
    for (const [index] of options.entries()) {
      const value = values[index];
      tr.createEl('td', { text: value === true ? '✓' : value === false ? '' : textValue(value) });
    }
  }
  const optionPrompt = textValue(props.optionPrompt);
  if (optionPrompt === '') return;
  const actions = cell.createDiv('a2ui-comparison-actions');
  for (const option of options) {
    const button = actions.createEl('button', { text: textValue(option.name) });
    button.addEventListener('click', () => {
      const text = fillTemplate(optionPrompt, option);
      if (text !== '') renderer.actions.onPrompt(text);
    });
  }
}

function drawActivityFeed(cell: HTMLElement, _renderer: SurfaceRenderer, _component: A2uiComponent, props: Record<string, unknown>): void {
  const events = Array.isArray(props.events) ? (props.events as Record<string, unknown>[]) : [];
  const list = cell.createEl('ul', { cls: 'a2ui-activity' });
  for (const entry of events) {
    const item = list.createEl('li', { cls: 'a2ui-activity-item' });
    if (textValue(entry.time) !== '') item.createSpan({ text: textValue(entry.time), cls: 'a2ui-activity-time' });
    item.createSpan({ text: textValue(entry.title ?? entry.label), cls: 'a2ui-activity-title' });
    if (textValue(entry.detail ?? entry.description) !== '') {
      item.createDiv({ text: textValue(entry.detail ?? entry.description), cls: 'a2ui-activity-detail' });
    }
  }
}

/** The photo URLs a Media carries: the evidence's own, in order; entries are
 * URLs or image records ({url}, {src}, {image}), as a connector returns them
 * (gold mediaUrls, the web app atom-value module). */
function mediaUrls(value: unknown): string[] {
  const entries: unknown[] = Array.isArray(value) ? value : typeof value === 'string' ? [value] : [];
  return [...new Set(entries.flatMap((entry) => {
    const raw = isRecord(entry) ? entry.url ?? entry.src ?? entry.image : entry;
    const url = textValue(raw).trim();
    return url !== '' ? [url] : [];
  }))];
}

/** A media set: the photos side by side; a photo that fails is dropped, and
 * when every one of them fails the frame looks for photos of its query
 * instead (gold MediaView: own photos win, a dead set falls back to the
 * query's open photos, an empty set renders nothing). */
function drawMediaSet(cell: HTMLElement, urls: readonly string[], alt: string, onExhausted?: () => void): void {
  const box = cell.createDiv('a2ui-media');
  let dropped = 0;
  for (const url of urls) {
    const img = box.createEl('img', { attr: { src: url, alt } });
    img.addEventListener('error', () => {
      if (img.parentElement !== box) return; // a re-draw already dropped it
      dropped += 1;
      img.remove();
      if (dropped < urls.length) return; // a failed photo is dropped, the rest stays
      onExhausted?.();
    });
  }
}

function drawMedia(cell: HTMLElement, renderer: SurfaceRenderer, component: A2uiComponent, props: Record<string, unknown>): void {
  const alt = textValue(props.alt).trim();
  const query = textValue(props.query).trim();
  const open = renderer.openPhotosOf(component);
  if (open !== undefined) {
    drawMediaSet(cell, open, alt);
    return;
  }
  const own = mediaUrls(props.images).filter(isSafeImageSrc).slice(0, 12);
  if (own.length > 0) {
    drawMediaSet(cell, own, alt, () => openPhotosForQuery(renderer, component, query));
    return;
  }
  if (query === '') return; // no photos, no query: the set renders nothing
  openPhotosForQuery(renderer, component, query);
}

/** The query's open photos, drawn into the frame when they settle. The same
 * search runs at most once per component, so a settled result never
 * re-paints itself in a loop. */
function openPhotosForQuery(renderer: SurfaceRenderer, component: A2uiComponent, query: string): void {
  void searchOpenImages(query, 6).then((found: readonly GalleryImage[]) => {
    if (found.length === 0) return;
    renderer.openPhotosSettled(component, found);
  });
}

function drawRating(cell: HTMLElement, _renderer: SurfaceRenderer, _component: A2uiComponent, props: Record<string, unknown>): void {
  const value = numberProp(props.value) ?? 0;
  const count = numberProp(props.count);
  const scale = numberProp(props.max) ?? (value <= 5 ? 5 : 10);
  const stars = Math.max(0, Math.min(5, Math.round((value / scale) * 5)));
  const box = cell.createSpan('a2ui-rating');
  box.createSpan({ text: '★'.repeat(stars) + '☆'.repeat(5 - stars), cls: 'a2ui-rating-stars' });
  box.createSpan({ text: ` ${value}${count !== undefined ? ` (${count.toLocaleString()})` : ''}`, cls: 'a2ui-rating-value' });
  if (textValue(props.source) !== '') box.createSpan({ text: ` ${textValue(props.source)}`, cls: 'a2ui-rating-source' });
}

function drawPrice(cell: HTMLElement, _renderer: SurfaceRenderer, _component: A2uiComponent, props: Record<string, unknown>): void {
  const value = numberProp(props.value);
  const currency = textValue(props.currency) || 'USD';
  let text = '';
  if (value !== undefined) {
    try {
      text = new Intl.NumberFormat(LOCALE, { style: 'currency', currency }).format(value);
    } catch {
      text = `${currency} ${value}`;
    }
  }
  const per = textValue(props.per);
  cell.createSpan({ text: per === '' ? text : `${text} / ${per}`, cls: 'a2ui-price' });
}

/**
 * A Button acts. An openUrl written as a literal is a real link (a native
 * anchor: the destination shows on hover, opens in a new tab, works in a
 * read-only view too — the shipped law). Any other action dispatches its
 * event with the bound context resolved at the moment of the click.
 */
function drawButton(cell: HTMLElement, renderer: SurfaceRenderer, component: A2uiComponent, props: Record<string, unknown>): void {
  const variant = textValue(props.variant) || 'default';
  const action = resolveAction(component);
  const openTarget = openUrlTarget(component);
  if (openTarget !== null) {
    const link = cell.createEl('a', {
      cls: `a2ui-button is-${variant} a2ui-button-link`,
      attr: { href: openTarget, target: '_blank', rel: 'noopener noreferrer' },
    });
    const child = renderer.childrenOf(component)[0];
    if (child !== undefined) renderer.drawChild(link, child);
    else link.setText(textValue(props.label ?? props.text));
    return;
  }
  const button = cell.createEl('button', {
    cls: `a2ui-button is-${variant}`,
    attr: { 'aria-disabled': String(action === null || props.invalid === true || props.disabled === true) },
  });
  const child = renderer.childrenOf(component)[0];
  if (child !== undefined) renderer.drawChild(button, child);
  else if (props.label !== undefined) button.setText(textValue(props.label));
  else if (props.text !== undefined) button.setText(textValue(props.text));
  if (action === null || props.invalid === true || props.disabled === true) {
    button.disabled = true;
    return;
  }
  button.addEventListener('click', () => {
    if (button.disabled) return;
    // The action's context resolves at the click: a bound field or URL reads
    // its current value right now, never the value the surface was built with.
    const context = renderer.resolveValue(action.context);
    if (action.kind === 'prompt') {
      const text = promptFollowUpText(isRecord(context) ? context : undefined);
      if (text === null) return;
      renderer.actions.onPrompt(text);
      renderer.acknowledge(button);
    } else {
      const url = isRecord(context) ? textValue(context.url) : '';
      if (url !== '' && isSafeLink(url)) renderer.actions.onOpen(url);
    }
  });
}

/** The action a component declares: the protocol's `prompt` event, or an
 * `openUrl` call (the plugin's two channels). Its context stays raw here:
 * the bound values resolve at the moment of the click. */
interface SurfaceAction {
  kind: 'prompt' | 'openUrl';
  context: Record<string, unknown>;
}

function resolveAction(component: A2uiComponent): SurfaceAction | null {
  const action = component.action;
  if (!isRecord(action)) return null;
  const event = action.event;
  if (isRecord(event) && event.name === PROMPT_EVENT) {
    return { kind: 'prompt', context: isRecord(event.context) ? event.context : {} };
  }
  const call = action.functionCall;
  if (isRecord(call) && (call['@call'] ?? call.call) === 'openUrl') {
    return { kind: 'openUrl', context: isRecord(call.args) ? call.args : {} };
  }
  return null;
}

/** The destination of a Button whose action is openUrl written as a literal:
 * such a Button is a link, not a request. A URL bound to the data model
 * dispatches through the action (the same scheme law applies). */
function openUrlTarget(component: A2uiComponent): string | null {
  const action = component.action;
  if (!isRecord(action) || !isRecord(action.functionCall)) return null;
  const call = action.functionCall;
  if ((call['@call'] ?? call.call) !== 'openUrl') return null;
  const url = isRecord(call.args) && typeof call.args['url'] === 'string' ? call.args['url'].trim() : '';
  return url !== '' && isSafeLink(url) ? url : null;
}

// ── The two-way controls ───────────────────────────────────────────────────

/** A control is ACTIVE when its value prop is bound (the binder writes the
 * data model); a literal prop renders the control disabled. Contract: a
 * read-only surface shows controls, it never lets them act. */
/** The bound value of a control prop. `native` marks the controls whose DOM
 * carries the value itself (input, select, checkbox): their write skips the
 * writer's own re-draw, so the node keeps focus while the model writes. The
 * button controls (switch, chips, segments) re-draw: their state is classes,
 * and the classes must land. */
function controlValue(renderer: SurfaceRenderer, component: A2uiComponent, prop: string, native = false): { value: unknown; set: ((value: unknown) => void) | null } {
  const binding = renderer.bind(component, prop);
  return {
    value: binding.value,
    set: binding.bound
      ? (next) => {
          if (native) renderer.setWriting(component.id);
          try {
            binding.set(next);
          } finally {
            if (native) renderer.setWriting(null);
          }
        }
      : null,
  };
}

/** The label shell every input sits in. */
function fieldShell(cell: HTMLElement, props: Record<string, unknown>): HTMLElement {
  const field = cell.createDiv('a2ui-field');
  const label = textValue(props.label);
  if (label !== '') field.createDiv({ text: label, cls: 'a2ui-field-label' });
  return field;
}

function drawTextField(cell: HTMLElement, renderer: SurfaceRenderer, component: A2uiComponent, props: Record<string, unknown>): void {
  const { value, set } = controlValue(renderer, component, 'value', true);
  const field = fieldShell(cell, props);
  const variant = textValue(props.variant);
  const input = field.createEl('input', {
    cls: 'a2ui-input',
    attr: {
      type: variant === 'obscured' ? 'password' : variant === 'number' ? 'number' : 'text',
      placeholder: textValue(props.placeholder),
    },
  });
  input.value = textValue(value);
  input.readOnly = set === null;
  input.addEventListener('input', () => set?.(variant === 'number' ? Number(input.value) : input.value));
}

function drawCheckBox(cell: HTMLElement, renderer: SurfaceRenderer, component: A2uiComponent, props: Record<string, unknown>): void {
  const { value, set } = controlValue(renderer, component, 'value', true);
  const label = textValue(props.label);
  const box = cell.createEl('label', { cls: 'a2ui-checkfield' });
  const input = box.createEl('input', { cls: 'a2ui-check', attr: { type: 'checkbox' } });
  if (label !== '') box.appendText(label);
  input.checked = value === true;
  input.disabled = set === null;
  input.addEventListener('change', () => set?.(input.checked === true));
}

interface ChoiceOption { label: string; value: string }

/** Options as the agent wrote them: records `{label, value}` or bare values.
 * A value of '' reads as the "All" choice. */
function choiceOptions(value: unknown): ChoiceOption[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const options: ChoiceOption[] = [];
  for (const entry of value) {
    const record: Record<string, unknown> = isRecord(entry) ? entry : { value: entry };
    const optionValue = textValue(record.value);
    const label = textValue(record.label) || optionValue;
    if (label === '' || seen.has(optionValue)) continue;
    seen.add(optionValue);
    options.push({ label, value: optionValue });
  }
  return options;
}

/** A ChoicePicker: chips, one value (re-clicking clears it) or several
 * (each click toggles the option inside the full list). */
function drawChoicePicker(cell: HTMLElement, renderer: SurfaceRenderer, component: A2uiComponent, props: Record<string, unknown>): void {
  const { value, set } = controlValue(renderer, component, 'value');
  const multiple = props.variant === 'multipleSelection';
  const options = choiceOptions(props.options);
  const picked = new Set(Array.isArray(value) ? (value as unknown[]).map(textValue) : value === undefined ? [] : [textValue(value)]);
  const box = fieldShell(cell, props);
  let filter = '';
  const list = box.createDiv('a2ui-choices');
  const paint = (): void => {
    list.empty();
    for (const option of options) {
      if (filter !== '' && !option.label.toLowerCase().includes(filter)) continue;
      const selected = picked.has(option.value);
      const chip = list.createEl('button', { text: option.label, cls: `a2ui-choice${selected ? ' is-selected' : ''}` });
      chip.setAttribute('aria-pressed', String(selected));
      chip.disabled = set === null;
      chip.addEventListener('click', () => {
        if (set === null) return;
        if (multiple) {
          const next = new Set(picked);
          if (next.has(option.value)) next.delete(option.value);
          else next.add(option.value);
          set(options.map((entry) => entry.value).filter((candidate) => next.has(candidate)));
        } else {
          set(picked.has(option.value) ? '' : option.value);
        }
      });
    }
  };
  if (props.filterable === true) {
    const search = box.createEl('input', { cls: 'a2ui-input a2ui-choices-filter', attr: { type: 'search' } });
    search.addEventListener('input', () => {
      filter = textValue(search.value).trim().toLowerCase();
      paint();
    });
  }
  paint();
}

/** A Slider is one range input; a RangeSlider is the pair (from, to) a live
 * filter reads (the same [from, to] law the DateRangePicker writes). */
function drawSlider(cell: HTMLElement, renderer: SurfaceRenderer, component: A2uiComponent, props: Record<string, unknown>, parts: 1 | 2): void {
  const { value, set } = controlValue(renderer, component, 'value', true);
  const field = fieldShell(cell, props);
  if (parts === 2) {
    const pair = Array.isArray(value) ? value : [];
    const low = field.createEl('input', { cls: 'a2ui-slider a2ui-slider-low' });
    const high = field.createEl('input', { cls: 'a2ui-slider a2ui-slider-high' });
    const min = numberProp(props.min) ?? 0;
    const max = numberProp(props.max) ?? 100;
    for (const [input, key] of [[low, 0], [high, 1]] as const) {
      input.type = 'range';
      input.min = String(min);
      input.max = String(max);
      input.step = String(numberProp(props.step) ?? 1);
      input.value = String(pair[key] ?? (key === 0 ? min : max));
      input.disabled = set === null;
      input.addEventListener('input', () => set?.([Number(low.value), Number(high.value)]));
    }
    return;
  }
  const input = field.createEl('input', {
    cls: 'a2ui-slider',
    attr: { type: 'range', min: String(numberProp(props.min) ?? 0), max: String(numberProp(props.max) ?? 100), step: String(numberProp(props.step) ?? 1) },
  });
  input.value = String(numberProp(value) ?? numberProp(props.min) ?? 0);
  input.disabled = set === null;
  input.addEventListener('input', () => set?.(Number(input.value)));
}

function drawDateInput(cell: HTMLElement, renderer: SurfaceRenderer, component: A2uiComponent, props: Record<string, unknown>, kind: 'date' | 'range'): void {
  const { value, set } = controlValue(renderer, component, 'value', true);
  const field = fieldShell(cell, props);
  const inputs = kind === 'range' && Array.isArray(value)
    ? [field.createEl('input', { cls: 'a2ui-input', attr: { type: 'date' } }), field.createEl('input', { cls: 'a2ui-input', attr: { type: 'date' } })]
    : [field.createEl('input', { cls: 'a2ui-input', attr: { type: 'date' } })];
  inputs.forEach((input, index) => {
    input.value = kind === 'range' && Array.isArray(value) ? textValue(value[index]) : textValue(value);
    input.disabled = set === null;
  });
  const commit = (): void => { set?.(kind === 'range' ? inputs.map((input) => input.value) : inputs[0]?.value); };
  for (const input of inputs) input.addEventListener('change', commit);
}

function drawSegmentedControl(cell: HTMLElement, renderer: SurfaceRenderer, component: A2uiComponent, props: Record<string, unknown>): void {
  const { value, set } = controlValue(renderer, component, 'value');
  const field = fieldShell(cell, props);
  const bar = field.createDiv('a2ui-segments');
  const current = textValue(value);
  for (const option of choiceOptions(props.options)) {
    const button = bar.createEl('button', { text: option.label, cls: `a2ui-segment${option.value === current ? ' is-active' : ''}` });
    button.setAttribute('aria-pressed', String(option.value === current));
    button.disabled = set === null;
    button.addEventListener('click', () => set?.(option.value));
  }
}

function drawSwitch(cell: HTMLElement, renderer: SurfaceRenderer, component: A2uiComponent, props: Record<string, unknown>): void {
  const { value, set } = controlValue(renderer, component, 'value');
  const label = textValue(props.label);
  const box = cell.createDiv('a2ui-switchfield');
  const toggle = box.createEl('button', {
    cls: `a2ui-switch${value === true ? ' is-on' : ''}`,
    attr: { role: 'switch', 'aria-checked': String(value === true) },
  });
  if (label !== '') box.createSpan({ text: label });
  toggle.disabled = set === null;
  toggle.addEventListener('click', () => set?.(value !== true));
}

function drawSelect(cell: HTMLElement, renderer: SurfaceRenderer, component: A2uiComponent, props: Record<string, unknown>): void {
  const { value, set } = controlValue(renderer, component, 'value', true);
  const field = fieldShell(cell, props);
  const select = field.createEl('select', { cls: 'a2ui-select' });
  const current = textValue(value);
  if (current === '' && textValue(props.placeholder) !== '') {
    select.createEl('option', { text: textValue(props.placeholder), value: '' });
  }
  for (const option of choiceOptions(props.options)) {
    const element = select.createEl('option', { text: option.label, value: option.value });
    if (option.value === current) element.selected = true;
  }
  select.disabled = set === null;
  select.addEventListener('change', () => set?.(select.value));
}

/** A Stepper walks the model's steps with its own position: back, next, and
 * the title of where the reader stands. */
function drawStepper(cell: HTMLElement, renderer: SurfaceRenderer, component: A2uiComponent, props: Record<string, unknown>): void {
  const steps = Array.isArray(props.steps) ? (props.steps as Record<string, unknown>[]) : [];
  if (steps.length === 0) {
    for (const ref of renderer.childrenOf(component)) renderer.drawChild(cell, ref);
    return;
  }
  const box = cell.createDiv('a2ui-stepper');
  let current = 0;
  const paint = (): void => {
    box.empty();
    const rail = box.createEl('ol', { cls: 'a2ui-stepper-rail' });
    steps.forEach((step, index) => {
      const item = rail.createEl('li', { cls: `a2ui-step ${index < current ? 'is-done' : index === current ? 'is-active' : 'is-pending'}` });
      const button = item.createEl('button');
      if (index === current) button.setAttribute('aria-current', 'step');
      button.disabled = index > current;
      button.createSpan({ text: index < current ? '✓' : '', cls: 'a2ui-step-dot' });
      const body = button.createSpan({ cls: 'a2ui-step-body' });
      body.createSpan({ text: textValue(step.title ?? step.label), cls: 'a2ui-step-title' });
      if (textValue(step.detail) !== '') body.createSpan({ text: textValue(step.detail), cls: 'a2ui-step-detail' });
      button.addEventListener('click', () => { current = index; paint(); });
    });
    const title = textValue(steps[current]?.title ?? steps[current]?.label);
    if (title !== '') box.createDiv({ text: title, cls: 'a2ui-stepper-title' });
    const nav = box.createDiv('a2ui-stepper-nav');
    if (current > 0) {
      nav.createEl('button', { text: 'Back', cls: 'a2ui-stepper-nav-btn' }).addEventListener('click', () => {
        current = Math.max(0, current - 1);
        paint();
      });
    }
    if (current < steps.length - 1) {
      nav.createEl('button', { text: 'Next', cls: 'a2ui-stepper-nav-btn' }).addEventListener('click', () => {
        current = Math.min(steps.length - 1, current + 1);
        paint();
      });
    }
  };
  paint();
}

/** A modal carries its content in `content` (the protocol's shape) or in its
 * children; either way it shows one panel, never a stack. */
function drawModal(cell: HTMLElement, renderer: SurfaceRenderer, component: A2uiComponent, props: Record<string, unknown>): void {
  const box = cell.createDiv('a2ui-modal');
  const refs = renderer.childrenOf(component);
  if (refs.length > 0) {
    for (const ref of refs) renderer.drawChild(box, ref);
    return;
  }
  const content = props.content;
  const list = typeof content === 'string' ? [content] : Array.isArray(content) ? content.filter((entry): entry is string => typeof entry === 'string') : [];
  for (const ref of list) renderer.drawChild(box, ref);
}

/** The class toggle, without assuming the ambient Element typing carries it. */
function toggleClass(element: HTMLElement, className: string, on: boolean): void {
  element.classList.toggle(className, on);
}

/** Fills a `{field}` template from a record: the field's value, or the
 * placeholder left as written when the record does not carry it. */
function fillTemplate(template: string, record: Record<string, unknown>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => {
    const value = record[key];
    return value === undefined || value === null || value === '' ? match : textValue(value);
  });
}

function numberProp(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return undefined;
}