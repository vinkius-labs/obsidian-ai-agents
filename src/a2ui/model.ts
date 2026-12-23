/**
 * THE A2UI SURFACE BINDER: the plugin's half of the A2UI contract.
 *
 * The model writes its answer once into a fence of ordered messages
 * (createSurface, updateComponents, updateDataModel). This binder keeps the
 * document (components map + data model), resolves dynamic values
 * ({"@path"} and {"@call"} against VINKIUS_FUNCTIONS), owns the two-way write
 * that controls make (the single write path into the data model), and notifies
 * only the components whose bound paths changed, so one control reshapes the
 * views bound to it and nothing else.
 *
 * CONTRACT SOURCES (evidence):
 * - the Vinkius web app: pointer semantics,
 *   message application order, promptFollowUpText, live sources.
 * - the A2UI web core package: DataModel signals
 *   keyed by path; updateComponents replaces a component's properties
 *   wholesale, it never merges; dynamic-value depth bound.
 */

import {
  REFRESH_RESULTS_KEY,
  type RefreshResult,
  type VinkiusFunctionDefinition,
  VINKIUS_FUNCTIONS,
} from './functions';

/** The surface every stored answer creates (fixed agent <-> renderer contract). */
export const ANSWER_SURFACE_ID = 'answer';

/** The one action the chat follows up on: it sends `context.text` as the next user message. */
export const PROMPT_EVENT = 'prompt';

/** The data-model key under which a live answer ships its records, by source key. */
export const LIVE_SOURCES_KEY = '_sources';

/** Dynamic values nest to this depth at most (mirrors @a2ui/web_core). */
const MAX_DYNAMIC_DEPTH = 1000;

/** Repair passes over the raw messages before a surface gives up (mirrors a2ui-answer.tsx). */
const REPAIR_ROUNDS = 3;

export interface A2uiComponent {
  id: string;
  component: string;
  [prop: string]: unknown;
}

export interface SurfaceDocument {
  components: Map<string, A2uiComponent>;
  rootId: string | null;
  data: Record<string, unknown>;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A {"@path": "/x"} record: a read of the data model at that JSON Pointer. */
export function isDataBinding(value: unknown): value is { readonly '@path': string } {
  return isRecord(value) && typeof value['@path'] === 'string';
}

/** A {"@call": "fn", "args": {...}} record: a function call over resolved arguments. */
export function isFunctionCall(value: unknown): value is { readonly '@call': string; readonly args?: Record<string, unknown> } {
  return isRecord(value) && typeof value['@call'] === 'string';
}

/** Pointer segments with JSON Pointer escapes (~0 = ~, ~1 = /) unescaped. */
export function pointerSegments(pointer: string): string[] {
  return pointer.split('/').filter(Boolean).map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'));
}

/** Reads a value out of the data model; undefined when the path is not there.
 * An own-key check keeps the walk off the prototype chain: "/toString" reads
 * nothing, never a function. */
export function readPointer(root: unknown, pointer: string): unknown {
  let node = root;
  for (const part of pointerSegments(pointer)) {
    if (Array.isArray(node)) node = node[Number(part)];
    else if (isRecord(node)) node = Object.prototype.hasOwnProperty.call(node, part) ? node[part] : undefined;
    else return undefined;
  }
  return node;
}

/**
 * Immutable deep set: each node along the path is cloned (structural sharing
 * below the spine), the leaf written through defineProperty so an untrusted key
 * like "__proto__" can never poison the chain.
 */
export function writePointer(root: unknown, pointer: string, value: unknown): Record<string, unknown> {
  const parts = pointerSegments(pointer);
  if (parts.length === 0) return isRecord(value) ? { ...value } : isRecord(root) ? root : {};
  return writeDeep(isRecord(root) ? { ...root } : {}, parts, value);
}

function writeDeep(node: Record<string, unknown>, parts: string[], value: unknown): Record<string, unknown> {
  const head = parts[0] as string;
  if (parts.length === 1) {
    const out: Record<string, unknown> = { ...node };
    setOwn(out, head, value);
    return out;
  }
  const child = node[head];
  const childObj: Record<string, unknown> = isRecord(child) ? child : {};
  const out: Record<string, unknown> = { ...node };
  setOwn(out, head, writeDeep(childObj, parts.slice(1), value));
  return out;
}

/** A URL the chat may open: http(s), mailto, tel. Anything else is refused. */
export const LINK_SCHEME = /^(https?:|mailto:|tel:)/i;

export function isSafeLink(url: string): boolean {
  return LINK_SCHEME.test(url);
}

/** A resource the surface may load: http(s), or an embedded image. The link
 * law extended to `img` sources — anything else never reaches the DOM. */
export const IMAGE_SCHEME = /^(https?:|data:image\/)/i;

export function isSafeImageSrc(src: string): boolean {
  return IMAGE_SCHEME.test(src);
}

/** Clones a JSON value (the data model holds only JSON), so nothing aliases live state. */
function deepClone(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry) => deepClone(entry));
  if (isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) setOwn(out, key, deepClone(entry));
    return out;
  }
  return value;
}

function setOwn(target: Record<string, unknown>, key: string, value: unknown): Record<string, unknown> {
  Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
  return target;
}

export interface SurfaceBinderOptions {
  /**
   * Host-backed functions: names the catalog declares without a `run`
   * (today only `refresh`). Returns the value, or a promise of it; the binder
   * re-notifies the watcher when a promise settles.
   */
  hostFunction?: (name: string, resolvedArgs: Record<string, unknown>) => unknown;
}

/** Two-way binding for one component prop. */
export interface Binding {
  readonly bound: boolean;
  /** Resolved value: the bound path's read, or the literal. */
  readonly value: unknown;
  /** Writes the bound path (a no-op when the prop is a literal). */
  set(value: unknown): void;
}

/** One watch return: drops the subscriptions. */
export type Subscription = () => void;

type Subscriber = () => void;

/**
 * The live document: components, data model, two-way writes and a dependency
 * graph keyed by path so a control change re-notifies only the components that
 * read it.
 */
export class SurfaceBinder {
  private data: Record<string, unknown>;
  private readonly listeners = new Map<string, Set<Subscriber>>();
  /** The values host functions settled with, keyed by (name, args): once a
   * call has settled, every later resolve of it reads the value directly —
   * synchronous, no re-fire, and the redraw the settle scheduled draws it. */
  private readonly hostResults = new Map<string, unknown>();

  constructor(document: SurfaceDocument, private readonly options: SurfaceBinderOptions = {}) {
    this.data = document.data;
  }

  /** The data model (read-only; writes go through `setValue`). */
  get model(): Readonly<Record<string, unknown>> {
    return this.data;
  }

  read(path: string): unknown {
    return readPointer(this.data, path);
  }

  /** The records a live answer ships, keyed by source key. */
  liveSources(): Readonly<Record<string, readonly Record<string, unknown>[]>> {
    const holder = readPointer(this.data, LIVE_SOURCES_KEY);
    if (!isRecord(holder)) return {};
    const sources: Record<string, Record<string, unknown>[]> = {};
    for (const [key, list] of Object.entries(holder)) {
      if (Array.isArray(list)) sources[key] = list.filter(isRecord);
    }
    return sources;
  }

  /** The recorded refresh results the delivery ships (`_results`), keyed by source. */
  refreshResults(): Readonly<Record<string, RefreshResult>> {
    const holder = readPointer(this.data, REFRESH_RESULTS_KEY);
    if (!isRecord(holder)) return {};
    const results: Record<string, RefreshResult> = {};
    for (const [key, entry] of Object.entries(holder)) {
      if (isRecord(entry) && isRecord(entry['args'])) {
        results[key] = { args: entry['args'], data: entry['data'] };
      }
    }
    return results;
  }

  /** Writes a path and notifies every component whose bindings touch it. */
  setValue(path: string, value: unknown): void {
    this.data = writePointer(this.data, path, deepClone(value));
    this.notify(path);
  }

  /** The write path of a component prop: its bound path when the prop is dynamic. */
  bind(component: A2uiComponent, prop: string): Binding {
    const raw = component[prop];
    if (!isDataBinding(raw)) {
      const literal = raw;
      return {
        bound: false,
        get value(): unknown {
          return literal;
        },
        set(): void {},
      };
    }
    const readValue = (target: string): unknown => this.read(target);
    const writeValue = (target: string, value: unknown): void => this.setValue(target, value);
    const path = absolutePath(raw['@path'], '/');
    return {
      bound: true,
      get value(): unknown {
        return readValue(path);
      },
      set(value: unknown): void {
        writeValue(path, value);
      },
    };
  }

  /** Every data-model path the component reads through its props. */
  pathsUsed(component: A2uiComponent, basePath = '/'): string[] {
    const paths: string[] = [];
    const walk = (value: unknown, depth: number): void => {
      if (depth > MAX_DYNAMIC_DEPTH) return;
      if (isDataBinding(value)) paths.push(absolutePath(value['@path'], basePath));
      else if (isFunctionCall(value)) walk(value.args, depth + 1);
      else if (Array.isArray(value)) for (const entry of value) walk(entry, depth + 1);
      else if (isRecord(value)) for (const entry of Object.values(value)) walk(entry, depth + 1);
    };
    walk(component, 0);
    return [...new Set(paths)];
  }

  /** Re-runs `onInvalidate` whenever a path this component reads changes. */
  watch(component: A2uiComponent, onInvalidate: Subscriber, basePath = '/'): Subscription {
    const unsubs = this.pathsUsed(component, basePath).map((path) => this.subscribe(path, onInvalidate));
    return () => {
      for (const off of unsubs) off();
    };
  }

  /**
   * Runs a catalog function over resolved arguments, or hands the name to the
   * host hook when the catalog carries no `run` (refresh). A settled host
   * call reads its value synchronously; the first run settles through
   * `onResolved`, which receives the value and the resolved arguments (a
   * refresh names its source there).
   */
  runFunction(
    name: string,
    resolvedArgs: Record<string, unknown>,
    onResolved?: (value: unknown, args: Record<string, unknown>) => void,
  ): unknown {
    const definition: VinkiusFunctionDefinition | undefined = VINKIUS_FUNCTIONS.find((entry) => entry.name === name);
    if (definition !== undefined && definition.run !== undefined) return definition.run(resolvedArgs);
    const key = JSON.stringify([name, resolvedArgs]);
    if (this.hostResults.has(key)) return this.hostResults.get(key);
    const hosted = this.options.hostFunction?.(name, resolvedArgs);
    if (hosted instanceof Promise) {
      void hosted.then(
        (value) => {
          this.hostResults.set(key, deepClone(value));
          onResolved?.(value, resolvedArgs);
        },
        () => onResolved?.(undefined, resolvedArgs),
      );
    }
    return hosted;
  }

  /**
   * Resolves a prop against the data model: dynamic values become their read,
   * calls run with the resolved arguments, arrays and records walk through.
   * Anything nested is resolved at the same time as the outer record.
   */
  resolve(value: unknown, basePath = '/', onResolved?: (value: unknown, args?: Record<string, unknown>) => void, depth = 0): unknown {
    if (depth > MAX_DYNAMIC_DEPTH) return undefined;
    if (isDataBinding(value)) return this.read(absolutePath(value['@path'], basePath));
    if (isFunctionCall(value)) {
      const args: Record<string, unknown> = {};
      const raw = isRecord(value.args) ? value.args : {};
      for (const [key, entry] of Object.entries(raw)) args[key] = this.resolve(entry, basePath, onResolved, depth + 1);
      return this.runFunction(value['@call'], args, onResolved);
    }
    if (Array.isArray(value)) return value.map((entry) => this.resolve(entry, basePath, onResolved, depth + 1));
    if (isRecord(value)) {
      const out: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(value)) {
        if (key === '__proto__') continue;
        setOwn(out, key, this.resolve(entry, basePath, onResolved, depth + 1));
      }
      return out;
    }
    return value;
  }

  private subscribe(path: string, listener: Subscriber): Subscription {
    const bucket = this.listeners.get(path) ?? new Set<Subscriber>();
    bucket.add(listener);
    this.listeners.set(path, bucket);
    return () => {
      bucket.delete(listener);
      if (bucket.size === 0) this.listeners.delete(path);
    };
  }

  private notify(written: string): void {
    const writtenParts = pointerSegments(written);
    for (const [registered, listeners] of [...this.listeners]) {
      const parts = pointerSegments(registered);
      if (isPrefix(writtenParts, parts) || isPrefix(parts, writtenParts)) {
        for (const listener of [...listeners]) listener();
      }
    }
  }
}

function isPrefix(a: string[], b: string[]): boolean {
  return a.length <= b.length && a.every((part, index) => part === b[index]);
}

/** Joins a component prop's relative path with the surface's base path. */
export function absolutePath(path: string, basePath: string): string {
  return path.startsWith('/') ? path : `${basePath.replace(/\/$/, '')}/${path}`;
}

function contextValueText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value);
}

/**
 * The follow-up message a `prompt` action sends: its text, then a blank line
 * and one `key: value` line per extra context entry. Null (the action drops)
 * when the text is empty, exactly like the shipped renderer.
 */
export function promptFollowUpText(context: Readonly<Record<string, unknown>> | undefined): string | null {
  if (!context) return null;
  const text = typeof context.text === 'string' ? context.text.trim() : '';
  if (!text) return null;
  const lines = Object.entries(context)
    .filter(([key]) => key !== 'text')
    .map(([key, value]) => `${key}: ${contextValueText(value)}`);
  return lines.length > 0 ? `${text}\n\n${lines.join('\n')}` : text;
}

export interface SurfaceRepair {
  /** The rebuilt document, or null when nothing valid remains. */
  readonly document: SurfaceDocument | null;
  readonly dropped: readonly string[];
}

/**
 * Rebuilds the surface from the raw messages. A component that fails
 * `validate` costs only itself: it is dropped, the pass re-runs over the same
 * messages, up to REPAIR_ROUNDS passes. The caller decides what renders when
 * nothing valid remains (the neutral state, never raw JSON).
 */
export function buildSurface(messagesJson: string, validate?: (component: A2uiComponent) => boolean): SurfaceRepair {
  const messages = parseMessages(messagesJson);
  if (messages === null) return { document: null, dropped: [] };
  const dropped = new Set<string>();
  for (let round = 0; round < REPAIR_ROUNDS; round++) {
    const document = assemble(messages, dropped);
    if (document === null) return { document: null, dropped: [...dropped] };
    if (validate === undefined) return { document, dropped: [...dropped] };
    const rejected: string[] = [];
    for (const component of document.components.values()) {
      if (!dropped.has(component.id) && !validate(component)) rejected.push(component.id);
    }
    if (rejected.length === 0) return { document, dropped: [...dropped] };
    for (const id of rejected) dropped.add(id);
  }
  const final = assemble(messages, dropped);
  return { document: final, dropped: [...dropped] };
}

type JsonRecord = Record<string, unknown>;

function parseMessages(messagesJson: string): JsonRecord[] | null {
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(messagesJson);
  } catch {
    const trimmed = messagesJson.trim();
    const wrapped = trimmed.startsWith('{') ? `[${trimmed}]` : trimmed;
    try {
      parsed = JSON.parse(wrapped);
    } catch {
      return null;
    }
  }
  const list = Array.isArray(parsed) ? parsed : isRecord(parsed) ? [parsed] : null;
  if (list === null || list.length === 0 || !list.every(isRecord)) return null;
  return list;
}

function assemble(messages: JsonRecord[], dropped: ReadonlySet<string>): SurfaceDocument | null {
  const components = new Map<string, A2uiComponent>();
  let data: Record<string, unknown> = {};
  let found = false;
  for (const message of messages) {
    const create = message['createSurface'];
    const update = message['updateComponents'];
    const dataUpdate = message['updateDataModel'];
    const body = isRecord(create) ? create : isRecord(update) ? update : null;
    if (body !== null && body['surfaceId'] === ANSWER_SURFACE_ID) {
      found = true;
      if (Array.isArray(body['components'])) {
        for (const entry of body['components']) {
          if (!isRecord(entry) || typeof entry['id'] !== 'string' || dropped.has(entry['id'])) continue;
          const id = entry['id'];
          const component = typeof entry['component'] === 'string' ? entry['component'] : '';
          if (component === '') continue;
    // updateComponents replaces a component's properties wholesale; the protocol
    // never merges, so the set overwrites any earlier entry under the same id.
          components.set(id, { ...(entry as A2uiComponent), id, component });
        }
      }
      if (isRecord(create) && isRecord(create['dataModel'])) data = deepClone(create['dataModel']) as Record<string, unknown>;
    }
    if (isRecord(dataUpdate) && dataUpdate['surfaceId'] === ANSWER_SURFACE_ID) {
      const path = typeof dataUpdate['path'] === 'string' ? dataUpdate['path'] : '/';
      data = writePointer(data, path, deepClone(dataUpdate['value']));
    }
  }
  if (!found) return null;
  breakCycles(components);
  return { components, rootId: findRoot(components), data };
}

/**
 * Breaks cyclic child references in place: a child pointer that names one of
 * its own ancestors drops the edge (the component stays, its back-edge goes),
 * so a delivered document never becomes a recursion trap in the renderer. A
 * cycle is an authoring artifact, not a contract worth drawing.
 */
function breakCycles(components: Map<string, A2uiComponent>): void {
  const walk = (id: string, stack: Set<string>): void => {
    const component = components.get(id);
    if (component === undefined || stack.has(id)) return;
    stack.add(id);
    for (const ref of childRefs(component)) {
      if (stack.has(ref)) dropRef(component, ref);
    }
    for (const ref of childRefs(component)) walk(ref, stack);
    stack.delete(id);
  };
  for (const id of components.keys()) walk(id, new Set());
}

/** Drops one child pointer from a component's declared child lists. */
function dropRef(component: A2uiComponent, ref: string): void {
  if (component['child'] === ref) delete component['child'];
  const children = component['children'];
  if (Array.isArray(children)) {
    component['children'] = children.filter((entry) => !(typeof entry === 'string' ? entry === ref : isRecord(entry) && entry['id'] === ref));
  }
  const instances = component['instances'];
  if (Array.isArray(instances)) {
    component['instances'] = instances.filter((entry) => !(isRecord(entry) && entry['id'] === ref));
  }
}

/** The component no other component points at: the surface's root. */
function findRoot(components: Map<string, A2uiComponent>): string | null {
  const referenced = new Set<string>();
  for (const component of components.values()) {
    for (const ref of childRefs(component)) referenced.add(ref);
  }
  for (const id of components.keys()) {
    if (!referenced.has(id)) return id;
  }
  return components.keys().next().value ?? null;
}

/** Every child id a component points at: `child`, string entries of `children`, `{componentId}` entries. */
export function childRefs(component: A2uiComponent): string[] {
  const refs: string[] = [];
  const single = component['child'];
  if (typeof single === 'string') refs.push(single);
  const many = component['children'];
  if (Array.isArray(many)) {
    for (const entry of many) {
      if (typeof entry === 'string') refs.push(entry);
      else if (isRecord(entry) && typeof entry['id'] === 'string') refs.push(entry['id']);
    }
  }
  const instances = component['instances'];
  if (Array.isArray(instances)) {
    for (const entry of instances) {
      if (isRecord(entry) && typeof entry['id'] === 'string') refs.push(entry['id']);
    }
  }
  return refs;
}