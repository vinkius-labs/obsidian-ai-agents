import type { StepShape } from './projection';

/**
 * The row labels, ported from the cloud's capability action dictionary
 * (the Vinkius web app capability dictionary). Every cloud row is written
 * for the person watching, in the cloud's own words: a first-party row never
 * names the plumbing ("Assistant", "run memory", "knowledge"), and a finished
 * call says what it came back with. The strings below are the engine's
 * English surface, verbatim; a count shows only when the result was read
 * whole, so a row never under-reports.
 */

const VINKIUS_CATALOG_CONNECTOR_NAME = 'Vinkius Catalog';
const VINKIUS_WEB_SCRAPER_CONNECTOR_NAME = 'Web Scraper';
const BOARD_TASK_CONNECTOR_NAME = 'Board task';
const ASSISTANT_CONNECTOR_NAME = 'assistant';
const BROWSER_CONNECTOR_NAME = 'Browser';
/** The engine's own separator inside a trace title: `connector — operation`. */
const CONNECTOR_OPERATION_SEPARATOR = ' — ';

type Tense = 'live' | 'past';

export interface ActionStep extends StepShape {
  outputPreview?: string;
}

interface ActionContext {
  tool: string;
  target: string | null;
  args: Record<string, unknown>;
  primary: string | null;
  tense: Tense;
  output: StepOutput | null;
  count: number | null;
}

type ActionTemplate = (context: ActionContext) => string | null;

export interface CapabilityActionDictionary {
  resolve(step: ActionStep, tense?: Tense, count?: number | null): string | null;
}

function thousands(count: number): string {
  return count.toLocaleString('en-US');
}

function tensed(tense: Tense, live: string, past: string, params: Record<string, string | number> = {}): string {
  return fill(tense === 'past' ? past : live, params);
}

function counted(count: number, one: string, other: string, params: Record<string, string | number> = {}): string {
  return fill(count === 1 ? one : other, { ...params, count });
}

function quoted(text: string): string {
  return `“${text}”`;
}

function fill(template: string, params: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (_token, key: string) => String(params[key] ?? `{${key}}`));
}

function readString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function splitTraceTitle(title: string): { target: string | null; operation: string } {
  const index = title.indexOf(CONNECTOR_OPERATION_SEPARATOR);
  if (index <= 0) return { target: null, operation: title };
  return {
    target: title.slice(0, index).trim() || null,
    operation: title.slice(index + CONNECTOR_OPERATION_SEPARATOR.length).trim() || title,
  };
}

function parseArguments(step: ActionStep): Record<string, unknown> {
  if (!step.inputPreview) return {};
  try {
    const parsed: unknown = JSON.parse(step.inputPreview);
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * A finished call's result as text, and as a record when it is JSON. `whole`
 * is false when a projection cut it short (the trailing ellipsis): counts
 * derived from a partial result would under-report, so they are not shown.
 */
interface StepOutput {
  text: string;
  record: Record<string, unknown> | null;
  whole: boolean;
}

function stepOutput(step: ActionStep): StepOutput | null {
  if (step.status !== 'completed') return null;
  const text = step.outputPreview?.trim();
  if (!text) return null;
  const whole = !text.endsWith('…');
  let record: Record<string, unknown> | null = null;
  if (whole) {
    try {
      const parsed: unknown = JSON.parse(text);
      record = isRecord(parsed) ? parsed : null;
    } catch {
      record = null;
    }
  }
  return { text, record, whole };
}

/** A leading numeric field, read even from a cut result (the tools write their counts first). */
function leadingCount(output: StepOutput | null, field: string): number | null {
  if (!output) return null;
  const direct = output.record?.[field];
  if (typeof direct === 'number' && Number.isFinite(direct)) return direct;
  const match = new RegExp(`"${field}"\\s*:\\s*(\\d+)`).exec(output.text);
  return match ? Number(match[1]) : null;
}

const SEARCH_ROW_KEYWORDS = 4;

function searchedKeywords(args: Record<string, unknown>): string | null {
  if (!Array.isArray(args.keywords)) return null;
  const keywords = args.keywords.map(readString).filter((keyword): keyword is string => keyword !== null);
  if (keywords.length === 0) return null;
  const shown = keywords.slice(0, SEARCH_ROW_KEYWORDS).join(', ');
  return keywords.length > SEARCH_ROW_KEYWORDS ? `${shown}, …` : shown;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDENTIFIER_PATTERN = /^(?:[0-9a-f]{24,}|[A-Za-z0-9_-]{32,})$/;
const NUMBER_ONLY = /^[\d\s.,:+\-/]+$/;

function renderTarget(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^(?:https?:\/\/|www\.)/i.test(trimmed)) {
    // A page reads as where it is (host and path); its query string and
    // fragment are machine parameters (coordinates, API fields, tracking),
    // never shown to the person.
    return trimmed
      .replace(/^(?:https?:\/\/)/i, '')
      .replace(/^www\./i, '')
      .replace(/[?#].*$/, '')
      .replace(/\/$/, '');
  }
  if (UUID_PATTERN.test(trimmed) || IDENTIFIER_PATTERN.test(trimmed)) return null;
  return quoted(trimmed);
}

/** A string made only of digits, signs and separators names nothing a person reads. */
function firstStringArgument(value: unknown): string | null {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed && !NUMBER_ONLY.test(trimmed) ? trimmed : null;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = firstStringArgument(entry);
      if (found) return found;
    }
    return null;
  }
  if (value && typeof value === 'object') {
    for (const entry of Object.values(value)) {
      const found = firstStringArgument(entry);
      if (found) return found;
    }
  }
  return null;
}

const ROUTING_ARGUMENT_KEYS: ReadonlySet<string> = new Set(['action']);

/** The routing verb itself is not a target; the call's own arguments are. */
function targetArguments(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !ROUTING_ARGUMENT_KEYS.has(key)));
}

function firstReadableTarget(value: unknown): string | null {
  if (typeof value === 'string') return renderTarget(value);
  if (Array.isArray(value)) {
    for (const entry of value) {
      const found = firstReadableTarget(entry);
      if (found) return found;
    }
    return null;
  }
  if (isRecord(value)) {
    for (const entry of Object.values(value)) {
      const found = firstReadableTarget(entry);
      if (found) return found;
    }
  }
  return null;
}

function readableTargetOf(step: ActionStep): string | null {
  return firstReadableTarget(targetArguments(parseArguments(step)));
}

const URL_IN_OUTPUT = /https?:\/\/[^\s"'<>\\)\]]+/gi;

function websiteHost(raw: string): string | null {
  try {
    const host = new URL(raw.replace(/\\\//g, '/')).hostname.toLowerCase().replace(/^www\./, '');
    return host || null;
  } catch {
    return null;
  }
}

function urlsIn(output: StepOutput | null): string[] {
  if (!output?.whole) return [];
  return [...output.text.matchAll(URL_IN_OUTPUT)].map(([url]) => url.replace(/\\\//g, '/'));
}

function countWebsites(output: StepOutput | null): number {
  return new Set(urlsIn(output).map(websiteHost).filter((host): host is string => host !== null)).size;
}

/** Distinct pages of one site in a result: the crawl's own reach. */
function countPages(output: StepOutput | null, site: string | null): number {
  const host = site ? websiteHost(site.includes('://') ? site : `https://${site}`) : null;
  const pages = new Set<string>();
  for (const url of urlsIn(output)) {
    if (host && websiteHost(url) !== host) continue;
    pages.add(url.replace(/[#?].*$/, '').replace(/\/$/, ''));
  }
  return pages.size;
}

const LONG_QUERY_LENGTH = 40;

function connectorOr(target: string | null): string {
  return target ?? 'this connector';
}

// ─── Vinkius Catalog ────────────────────────────────────────────────────────

function createCatalogActions(): Record<string, ActionTemplate> {
  return {
    search_catalog: ({ args, primary, tense, output, count }) => {
      const looking = searchedKeywords(args) ?? primary;
      if (!looking) return tensed(tense, 'Searching thousands of Vinkius connectors', 'Searched Vinkius connectors');
      const results = output?.record?.results;
      if (tense === 'past' && (count !== null || Array.isArray(results))) {
        const found = count !== null ? count : (results as unknown[]).length;
        if (found === 0) return `No Vinkius connector yet for ${looking}`;
        return counted(found,
          `Found 1 Vinkius connector for ${looking}`,
          `Found ${thousands(found)} Vinkius connectors for ${looking}`);
      }
      return tensed(tense,
        `Searching thousands of Vinkius connectors for ${looking}`,
        `Searched Vinkius connectors for ${looking}`);
    },
    active_mcps: ({ tense }) => tensed(tense,
      'Checking the apps you already connected',
      'Checked the apps you already connected'),
    list_tools: ({ target, tense }) => tensed(tense,
      `Discovering everything ${connectorOr(target)} can do`,
      `Discovered everything ${connectorOr(target)} can do`),
    get_credentials_schema: ({ target, tense }) => tensed(tense,
      `Checking what ${connectorOr(target)} needs to connect`,
      `Checked what ${connectorOr(target)} needs to connect`),
    credentials_status: ({ target, tense }) => tensed(tense,
      `Checking your ${connectorOr(target)} connection`,
      `Checked your ${connectorOr(target)} connection`),
    set_credentials: ({ target, tense }) => tensed(tense,
      `Securely connecting ${connectorOr(target)}`,
      `Securely connected ${connectorOr(target)}`),
    get_connect_token: ({ target, tense }) => tensed(tense,
      `Opening a secure connection to ${connectorOr(target)}`,
      `Opened a secure connection to ${connectorOr(target)}`),
  };
}

// ─── Board task ─────────────────────────────────────────────────────────────

function createBoardTaskActions(): Record<string, ActionTemplate> {
  return {
    board_task_deliver: ({ args, tense }) => {
      const title = readString(args.title);
      return title
        ? tensed(tense, `Delivering ${quoted(title)}`, `Delivered ${quoted(title)}`)
        : tensed(tense, 'Delivering the result', 'Delivered the result');
    },
    board_task_context: ({ tense }) => tensed(tense, 'Reading the task', 'Read the task'),
    board_task_report_plan_issue: ({ tense }) => tensed(tense,
      'Telling Vinkius the plan needs a change',
      'Told Vinkius the plan needs a change'),
  };
}

function renderInvokeAction({ target, args, tense }: ActionContext): string | null {
  const remote = firstStringArgument(targetArguments(args.arguments));
  const action = humanizeAction(readString(args.tool) ?? '');
  if (!target) return tensed(tense, `Running ${action}`, `Ran ${action}`);
  const params = { connector: target, action };
  return remote
    ? tensed(tense,
      `Using ${params.connector} to ${params.action} for ${quoted(remote)}`,
      `Used ${params.connector} to ${params.action} for ${quoted(remote)}`)
    : tensed(tense,
      `Using ${params.connector} to ${params.action}`,
      `Used ${params.connector} to ${params.action}`);
}

/** Trim the plumbing from a tool operation and read it in lower case. */
function humanizeAction(operation: string): string {
  return operation.split(/[_\s-]+/).filter(Boolean).join(' ').toLowerCase();
}

class ConnectorActionDictionary implements CapabilityActionDictionary {
  private readonly connectorName: string;
  private readonly actions: Record<string, ActionTemplate>;

  constructor(connectorName: string, actions: Record<string, ActionTemplate>) {
    this.connectorName = connectorName;
    this.actions = actions;
  }

  resolve(step: ActionStep, tense: Tense = 'live', count: number | null = null): string | null {
    if (step.kind !== 'capability') return null;
    const belongsToConnector = step.connectorName === this.connectorName;
    const { target, operation } = splitTraceTitle(step.title);
    if (!belongsToConnector && !(step.connectorName === undefined && this.actions[operation])) {
      return null;
    }
    const args = parseArguments(step);
    const context: ActionContext = {
      tool: operation,
      target,
      args,
      primary: firstStringArgument(targetArguments(parsePreview(step))),
      tense,
      output: stepOutput(step),
      count,
    };
    const template = this.actions[operation]
      ?? (readString(args.tool) || target ? renderInvokeAction : null);
    return template ? template(context) : null;
  }
}

function parsePreview(step: ActionStep): Record<string, unknown> | undefined {
  if (!step.inputPreview) return undefined;
  try {
    return JSON.parse(step.inputPreview) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

// ─── The assistant's own abilities (documents, memory, the plan) ────────────

function capabilityPrimaryArgument(step: ActionStep): string | null {
  const parsed = parsePreview(step);
  return firstStringArgument(targetArguments(parsed));
}

function knowledgeDocuments(output: StepOutput | null): string[] {
  const listed = output?.record?.documents;
  if (Array.isArray(listed)) {
    return listed.map((entry) => (isRecord(entry) ? readString(entry.filename) : null))
      .filter((name): name is string => name !== null);
  }
  if (!output) return [];
  const names = new Set<string>();
  for (const match of output.text.matchAll(/"filename"\s*:\s*"([^"]+)"/g)) {
    const name = match[1];
    if (name !== undefined) names.add(name);
  }
  return [...names];
}

function renderKnowledgeSearch({ args, tense, output, count }: ActionContext): string {
  const query = quoteArg(args, 'query');
  const found = count !== null ? count : leadingCount(output, 'count');
  if (tense === 'past' && found !== null) {
    if (found === 0) return query ? `Nothing in your documents about ${query}` : 'Searched your documents';
    const [document, ...others] = knowledgeDocuments(output);
    if (document && others.length === 0) {
      return counted(found, `Found 1 passage in ${document}`, `Found ${found} passages in ${document}`);
    }
    if (document) {
      return counted(others.length,
        `Found ${found} passages in ${document} and 1 other document`,
        `Found ${found} passages in ${document} and ${others.length} other documents`);
    }
  }
  return query
    ? tensed(tense, `Searching your documents for ${query}`, `Searched your documents for ${query}`)
    : tensed(tense, 'Searching your documents', 'Searched your documents');
}

function quoteArg(args: Record<string, unknown>, key: string): string | null {
  const value = readString(args[key]);
  return value ? quoted(value) : null;
}

function renderMemorySearch({ args, tense, output, count }: ActionContext): string {
  const query = quoteArg(args, 'query') ?? quoted('…');
  const found = count !== null ? count : leadingCount(output, 'count');
  if (tense === 'past' && found !== null) {
    if (found === 0) return `Nothing remembered about ${query} yet`;
    return counted(found,
      'Remembered 1 thing you told me',
      `Remembered ${found} things you told me`);
  }
  return tensed(tense,
    `Remembering what you told me about ${query}`,
    `Remembered what you told me about ${query}`);
}

function renderMemoryWrite({ args, tense }: ActionContext): string {
  const fact = quoteArg(args, 'content');
  return fact
    ? tensed(tense, `Saving to memory: ${fact}`, `Will remember next time: ${fact}`)
    : tensed(tense, 'Saving this to memory', 'Saved to memory for next time');
}

function renderChatHistory({ args, tense, output, count }: ActionContext): string {
  const query = quoteArg(args, 'query') ?? quoted('…');
  const found = count !== null ? count : leadingCount(output, 'count');
  if (tense === 'past' && found !== null) {
    if (found === 0) return `Nothing earlier in this conversation about ${query}`;
    return counted(found,
      'Found 1 earlier moment in this conversation',
      `Found ${found} earlier moments in this conversation`);
  }
  return tensed(tense,
    `Looking back through this conversation for ${query}`,
    `Looked back through this conversation for ${query}`);
}

function renderRunMemoryRecall({ tense, output, count }: ActionContext): string {
  const total = count !== null ? count : leadingCount(output, 'total');
  if (tense === 'past' && total !== null && total > 0) {
    return counted(total,
      'Went back over 1 earlier finding',
      `Went back over ${total} earlier findings`);
  }
  return tensed(tense,
    'Going back over what I found earlier',
    'Went back over what I found earlier');
}

function planItems(args: Record<string, unknown>): Array<{ content: string; status: string }> | null {
  if (!Array.isArray(args.todos)) return null;
  return args.todos.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    const content = readString(entry.content);
    return content ? [{ content, status: readString(entry.status) ?? 'pending' }] : [];
  });
}

function renderPlan({ args, tense }: ActionContext): string {
  const items = planItems(args);
  if (!items || items.length === 0) return tensed(tense, 'Reviewing the plan', 'Reviewed the plan');
  const current = items.find((item) => item.status === 'in_progress');
  if (current) return tensed(tense, `Now working on: ${current.content}`, `Worked on: ${current.content}`);
  const open = items.filter((item) => item.status === 'pending' || item.status === 'in_progress');
  if (open.length === 0) {
    return items.length === 1 ? 'Completed the 1 step of the plan' : `Completed all ${items.length} steps of the plan`;
  }
  return tense === 'past'
    ? (items.length === 1 ? 'Planned 1 step' : `Planned ${items.length} steps`)
    : (items.length === 1 ? 'Planning 1 step' : `Planning ${items.length} steps`);
}

function renderCredentialsSetup({ args, tense }: ActionContext): string {
  const connector = isRecord(args.connector)
    ? readString((args.connector as Record<string, unknown>).name) ?? readString((args.connector as Record<string, unknown>).slug)
    : null;
  return tensed(tense,
    `Getting ${connectorOr(connector)} ready for you`,
    `Got ${connectorOr(connector)} ready for you`);
}

function renderCapabilityLoad({ args, tense }: ActionContext): string {
  const count = Array.isArray(args.ids) ? args.ids.length : 0;
  if (count === 0) return tensed(tense, 'Unlocking new abilities', 'Unlocked new abilities');
  return tense === 'past'
    ? (count === 1 ? 'Unlocked 1 new ability' : `Unlocked ${count} new abilities`)
    : (count === 1 ? 'Unlocking 1 new ability' : `Unlocking ${count} new abilities`);
}

const ASSISTANT_ACTIONS: Readonly<Record<string, ActionTemplate>> = {
  knowledge_search: renderKnowledgeSearch,
  memory_search: renderMemorySearch,
  memory_write: renderMemoryWrite,
  memory_edit: ({ tense }) => tensed(tense, 'Updating a memory', 'Updated a memory'),
  memory_forget: ({ tense }) => tensed(tense, 'Forgetting a memory', 'Forgot a memory'),
  chat_history_recall: renderChatHistory,
  run_memory_recall: renderRunMemoryRecall,
  run_memory_consolidate: ({ tense }) => tensed(tense,
    'Organizing everything found so far',
    'Organized everything found so far'),
  todo: renderPlan,
  ask_credentials_user: renderCredentialsSetup,
  load_capabilities: renderCapabilityLoad,
};

class AssistantActionDictionary implements CapabilityActionDictionary {
  resolve(step: ActionStep, tense: Tense = 'live', count: number | null = null): string | null {
    if (step.kind !== 'capability') return null;
    const { target, operation } = splitTraceTitle(step.title);
    const owner = step.connectorName ?? target;
    if (owner?.toLowerCase() !== ASSISTANT_CONNECTOR_NAME) return null;
    const template = ASSISTANT_ACTIONS[operation];
    if (!template) return null;
    return template({
      tool: operation,
      target,
      args: parseArguments(step),
      primary: capabilityPrimaryArgument(step),
      tense,
      output: stepOutput(step),
      count,
    });
  }
}

// ─── Any other connector: the tool's own name, made readable ────────────────

class CompositeCapabilityActionDictionary implements CapabilityActionDictionary {
  private readonly dictionaries: readonly CapabilityActionDictionary[];

  constructor(dictionaries: readonly CapabilityActionDictionary[]) {
    this.dictionaries = dictionaries;
  }

  resolve(step: ActionStep, tense: Tense = 'live', count: number | null = null): string | null {
    for (const dictionary of this.dictionaries) {
      const action = dictionary.resolve(step, tense, count);
      if (action) return action;
    }
    return null;
  }
}

const ACTION_VERBS: Record<string, string> = {
  recall: 'recalling',
  search: 'searching',
  read: 'reading',
  crawl: 'crawling',
  scrape: 'scraping',
  fetch: 'fetching',
  get: 'fetching',
  list: 'listing',
  create: 'creating',
  add: 'adding',
  write: 'writing',
  set: 'configuring',
  update: 'updating',
  edit: 'updating',
  remove: 'removing',
  delete: 'deleting',
  forget: 'forgetting',
  invoke: 'invoking',
  run: 'running',
  execute: 'executing',
  detect: 'detecting',
  discover: 'discovering',
  enable: 'enabling',
  disable: 'disabling',
  manage: 'managing',
  clear: 'clearing',
  rename: 'renaming',
  select: 'opening',
  pin: 'pinning',
  validate: 'validating',
  install: 'installing',
  refresh: 'refreshing',
  monitor: 'monitoring',
  analyze: 'analyzing',
  summarize: 'summarizing',
};

const IRREGULAR_PAST_VERBS: Record<string, string> = {
  reading: 'read',
  running: 'ran',
  writing: 'wrote',
  forgetting: 'forgot',
};

function pastOf(gerund: string): string {
  const irregular = IRREGULAR_PAST_VERBS[gerund.toLowerCase()];
  if (irregular) return irregular;
  return `${gerund.slice(0, -'ing'.length)}ed`;
}

const INTERROGATING_VERBS = new Set(['search', 'analyze', 'validate']);
const MODIFIER_TOKENS = new Set(['batch', 'bulk', 'parallel', 'quick', 'raw']);

function narrateOperation(operation: string): { gerund: string; past: string; object: string } | null {
  const tokens = operation.split(/[_\s-]+/).filter(Boolean);
  if (tokens.length === 0) return null;
  let verbIndex = -1;
  for (let i = tokens.length - 1; i >= 0; i--) {
    const token = tokens[i];
    if (token !== undefined && ACTION_VERBS[token.toLowerCase()]) {
      verbIndex = i;
      break;
    }
  }
  if (verbIndex === -1) {
    const fallback = humanizeToolName(operation).toLowerCase();
    return { gerund: fallback, past: fallback, object: '' };
  }
  const verbToken = tokens[verbIndex];
  if (verbToken === undefined) return null;
  const verb = ACTION_VERBS[verbToken.toLowerCase()];
  if (verb === undefined) return null;
  const rest = tokens.filter((_, i) => i !== verbIndex);
  const modifiers = rest.filter((token) => MODIFIER_TOKENS.has(token.toLowerCase()));
  const objectTokens = rest.filter((token) => !MODIFIER_TOKENS.has(token.toLowerCase()));
  const object = objectTokens.map((token) => token.toLowerCase()).join(' ');
  if (modifiers.length > 0 && objectTokens.length === 0) {
    const compound = modifiers.map((token) => token.toLowerCase()).join('-');
    return {
      gerund: `${compound}-${verb.toLowerCase()}`,
      past: `${compound}-${pastOf(verb)}`,
      object: '',
    };
  }
  return { gerund: verb, past: pastOf(verb), object };
}

function humanizeToolName(operation: string): string {
  return operation
    .split(/[_\s-]+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');
}

function isSearchOperation(operation: string): boolean {
  const tokens = operation.split(/[_\s-]+/).filter(Boolean);
  return tokens[tokens.length - 1]?.toLowerCase() === 'search';
}

/** A web search whose query is too long to quote: the row says how far it reached instead. */
function narrateWebSearch(
  query: string | null,
  output: StepOutput | null,
  tense: Tense,
  count: number | null = null,
): string {
  if (tense === 'past') {
    const websites = count !== null ? count : countWebsites(output);
    if (websites > 0) {
      return query
        ? counted(websites, `Found 1 website about ${query}`, `Found ${websites} websites about ${query}`)
        : counted(websites, 'Found 1 website', `Found ${websites} websites`);
    }
  }
  return query
    ? tensed(tense, `Searching the web for ${query}`, `Searched the web for ${query}`)
    : tensed(tense, 'Searching the web', 'Searched the web');
}

class HumanizedActionDictionary implements CapabilityActionDictionary {
  resolve(step: ActionStep, tense: Tense = 'live', count: number | null = null): string | null {
    if (step.kind !== 'capability') return null;
    const { target, operation } = splitTraceTitle(step.title);
    const query = capabilityPrimaryArgument(step);
    const narration = narrateOperation(operation);
    if (!narration) return null;
    if (query && query.length > LONG_QUERY_LENGTH && isSearchOperation(operation)
      && (!narration.object || narration.object === 'web')) {
      return narrateWebSearch(null, stepOutput(step), tense, count);
    }
    const verb = tense === 'past' ? narration.past : narration.gerund;
    const actor = target ? (tense === 'past' ? `${target} ` : `${target} is `) : '';
    const targetValue = readableTargetOf(step);
    const needsPreposition = INTERROGATING_VERBS.has(
      operation.split(/[_\s-]+/).pop()?.toLowerCase() ?? '',
    );
    const objectPhrase = narration.object ? ` ${narration.object}` : '';
    const targetPhrase = targetValue
      ? needsPreposition
        ? ` for ${targetValue}`
        : ` ${targetValue}`
      : '';
    return `${actor}${verb}${objectPhrase}${targetPhrase}`.trim();
  }
}

// ─── Browser ────────────────────────────────────────────────────────────────

interface BrowserPhrase {
  args?: readonly string[];
  verb?: readonly [live: string, past: string];
  bare: readonly [live: string, past: string];
}

function rides(
  args: readonly string[],
  verb: readonly [live: string, past: string],
  bare: readonly [live: string, past: string],
): BrowserPhrase {
  return { args, verb, bare };
}

function fixed(live: string, past: string): BrowserPhrase {
  return { bare: [live, past] };
}

function isBrowserConnector(connectorName: string | null | undefined): boolean {
  return connectorName === BROWSER_CONNECTOR_NAME || connectorName === 'Playwright';
}

const BROWSER_PHRASES: Readonly<Record<string, BrowserPhrase>> = {
  browser_web_read: rides(['url'], ['Browsing', 'Browsed'], ['Browsing the web', 'Browsed the web']),
  browser_navigate: rides(['url'], ['Opening', 'Opened'], ['Opening the page', 'Opened the page']),
  browser_navigate_back: fixed('Going back a page', 'Went back a page'),
  browser_navigate_forward: fixed('Going forward a page', 'Went forward a page'),
  browser_reload: fixed('Reloading the page', 'Reloaded the page'),
  browser_snapshot: fixed('Reading the page', 'Read the page'),
  browser_wait_for: fixed('Waiting for the page', 'Waited for the page'),
  browser_tabs: fixed('Switching tabs', 'Switched tabs'),
  browser_status: fixed('Checking the browser', 'Checked the browser'),
  browser_get_config: fixed('Checking browser settings', 'Checked browser settings'),
  browser_close: fixed('Closing the browser', 'Closed the browser'),
  browser_resize: fixed('Resizing the window', 'Resized the window'),
  browser_resume: fixed('Resuming the page', 'Resumed the page'),
  browser_click: rides(['element'], ['Clicking', 'Clicked'], ['Clicking on the page', 'Clicked on the page']),
  browser_hover: rides(['element'], ['Hovering over', 'Hovered over'], ['Moving over the page', 'Moved over the page']),
  browser_type: rides(['element'], ['Typing into', 'Typed into'], ['Typing on the page', 'Typed on the page']),
  browser_press_sequentially: rides(['element'], ['Typing into', 'Typed into'], ['Typing on the page', 'Typed on the page']),
  browser_press_key: rides(['key'], ['Pressing', 'Pressed'], ['Pressing a key', 'Pressed a key']),
  browser_keydown: rides(['key'], ['Pressing', 'Pressed'], ['Pressing a key', 'Pressed a key']),
  browser_keyup: fixed('Releasing a key', 'Released a key'),
  browser_fill_form: fixed('Filling in the form', 'Filled in the form'),
  browser_select_option: fixed('Choosing an option', 'Chose an option'),
  browser_check: rides(['element'], ['Checking', 'Checked'], ['Checking a checkbox', 'Checked a checkbox']),
  browser_uncheck: rides(['element'], ['Unchecking', 'Unchecked'], ['Unchecking a checkbox', 'Unchecked a checkbox']),
  browser_drag: rides(['element'], ['Dragging', 'Dragged'], ['Dragging on the page', 'Dragged on the page']),
  browser_drop: rides(['element'], ['Dropping onto', 'Dropped onto'], ['Dropping onto the page', 'Dropped onto the page']),
  browser_file_upload: fixed('Uploading files', 'Uploaded files'),
  browser_evaluate: fixed('Running page code', 'Ran page code'),
  browser_run_code_unsafe: fixed('Running page code', 'Ran page code'),
  browser_handle_dialog: fixed('Handling a dialog', 'Handled a dialog'),
  browser_mouse_wheel: fixed('Scrolling the page', 'Scrolled the page'),
  browser_mouse_click_xy: fixed('Clicking on the page', 'Clicked on the page'),
  browser_mouse_down: fixed('Moving the pointer', 'Moved the pointer'),
  browser_mouse_up: fixed('Moving the pointer', 'Moved the pointer'),
  browser_mouse_move_xy: fixed('Moving the pointer', 'Moved the pointer'),
  browser_mouse_drag_xy: fixed('Dragging on the page', 'Dragged on the page'),
  browser_take_screenshot: fixed('Capturing the screen', 'Captured the screen'),
  browser_console_messages: fixed('Checking the console', 'Checked the console'),
  browser_console_clear: fixed('Clearing the console', 'Cleared the console'),
  browser_network_requests: fixed('Checking network requests', 'Checked network requests'),
  browser_network_request: fixed('Checking a network request', 'Checked a network request'),
  browser_network_clear: fixed('Clearing network requests', 'Cleared network requests'),
  browser_network_state_set: fixed('Updating network state', 'Updated network state'),
  browser_find: rides(['text'], ['Looking for', 'Looked for'], ['Looking through the page', 'Looked through the page']),
  browser_highlight: rides(['element'], ['Highlighting', 'Highlighted'], ['Highlighting the page', 'Highlighted the page']),
  browser_hide_highlight: fixed('Removing highlights', 'Removed highlights'),
  browser_annotate: fixed('Annotating the page', 'Annotated the page'),
  browser_generate_locator: fixed('Creating a locator', 'Created a locator'),
  browser_verify_element_visible: rides(['element', 'text'], ['Verifying', 'Verified'], ['Verifying the page', 'Verified the page']),
  browser_verify_list_visible: rides(['element', 'text'], ['Verifying', 'Verified'], ['Verifying the page', 'Verified the page']),
  browser_verify_text_visible: rides(['text', 'element'], ['Verifying', 'Verified'], ['Verifying the page', 'Verified the page']),
  browser_verify_value: rides(['element'], ['Verifying', 'Verified'], ['Verifying the value', 'Verified the value']),
  browser_cookie_get: fixed('Reading cookies', 'Read cookies'),
  browser_cookie_list: fixed('Reading cookies', 'Read cookies'),
  browser_cookie_set: fixed('Updating cookies', 'Updated cookies'),
  browser_cookie_delete: fixed('Deleting cookies', 'Deleted cookies'),
  browser_cookie_clear: fixed('Clearing cookies', 'Cleared cookies'),
  browser_localstorage_get: fixed('Reading the site’s storage', 'Read the site’s storage'),
  browser_localstorage_list: fixed('Reading the site’s storage', 'Read the site’s storage'),
  browser_localstorage_set: fixed('Updating the site’s storage', 'Updated the site’s storage'),
  browser_localstorage_delete: fixed('Deleting from the site’s storage', 'Deleted from the site’s storage'),
  browser_localstorage_clear: fixed('Clearing the site’s storage', 'Cleared the site’s storage'),
  browser_sessionstorage_get: fixed('Reading the site’s session storage', 'Read the site’s session storage'),
  browser_sessionstorage_list: fixed('Reading the site’s session storage', 'Read the site’s session storage'),
  browser_sessionstorage_set: fixed('Updating the site’s session storage', 'Updated the site’s session storage'),
  browser_sessionstorage_delete: fixed('Deleting from the site’s session storage', 'Deleted from the site’s session storage'),
  browser_sessionstorage_clear: fixed('Clearing the site’s session storage', 'Cleared the site’s session storage'),
  browser_set_storage_state: fixed('Saving the session’s storage', 'Saved the session’s storage'),
  browser_storage_state: fixed('Reading the session’s storage', 'Read the session’s storage'),
  browser_pdf_save: fixed('Saving the page as PDF', 'Saved the page as PDF'),
  browser_start_recording: fixed('Starting a recording', 'Started a recording'),
  browser_stop_recording: fixed('Stopping the recording', 'Stopped the recording'),
  browser_start_tracing: fixed('Starting a trace', 'Started a trace'),
  browser_stop_tracing: fixed('Stopping the trace', 'Stopped the trace'),
  browser_start_video: fixed('Starting a video', 'Started a video'),
  browser_stop_video: fixed('Stopping the video', 'Stopped the video'),
  browser_video_chapter: fixed('Marking a video chapter', 'Marked a video chapter'),
  browser_video_hide_actions: fixed('Hiding video controls', 'Hid video controls'),
  browser_video_show_actions: fixed('Showing video controls', 'Showed video controls'),
  browser_route: fixed('Routing the page’s requests', 'Routed the page’s requests'),
  browser_unroute: fixed('Stopping a request route', 'Stopped a request route'),
  browser_route_list: fixed('Listing request routes', 'Listed request routes'),
  browser_recall_trail: fixed('Reviewing visited pages', 'Reviewed visited pages'),
  browser_search_site: rides(['site'], ['Searching', 'Searched'], ['Searching the site', 'Searched the site']),
  browser_extract: rides(['url'], ['Reading fields from', 'Read fields from'], ['Reading the page’s fields', 'Read the page’s fields']),
  browser_verify_goal: fixed('Verifying the goal on the page', 'Verified the goal on the page'),
  browser_recall_workflow: fixed('Reviewing how this site worked', 'Reviewed how this site worked'),
  webmcp_list: fixed('Listing this site’s tools', 'Listed this site’s tools'),
  webmcp_call: rides(['name'], ['Using', 'Used'], ['Calling this site’s tool', 'Called this site’s tool']),
};

function browserFallback(context: ActionContext): string {
  const url = firstReadableTarget(context.args.url);
  if (url) return `${context.tense === 'past' ? 'Opened' : 'Opening'} ${url}`;
  return context.tense === 'past' ? 'Worked on the page' : 'Working on the page';
}

function renderBrowserAction(context: ActionContext): string {
  const entry = BROWSER_PHRASES[context.tool];
  if (!entry) return browserFallback(context);
  const [bareLive, barePast] = entry.bare;
  if (entry.verb && entry.args) {
    for (const key of entry.args) {
      const value = firstReadableTarget(context.args[key]);
      if (value) return `${context.tense === 'past' ? entry.verb[1] : entry.verb[0]} ${value}`;
    }
  }
  return context.tense === 'past' ? barePast : bareLive;
}

class BrowserActionDictionary implements CapabilityActionDictionary {
  resolve(step: ActionStep, tense: Tense = 'live', count: number | null = null): string | null {
    if (step.kind !== 'capability') return null;
    const { target, operation } = splitTraceTitle(step.title);
    const belongsToConnector = isBrowserConnector(step.connectorName);
    const isLegacyTitleMatch = step.connectorName === undefined && isBrowserConnector(target);
    if (!belongsToConnector && !isLegacyTitleMatch) return null;
    return renderBrowserAction({
      tool: operation,
      target,
      args: parseArguments(step),
      primary: capabilityPrimaryArgument(step),
      tense,
      output: null,
      count,
    });
  }
}

// ─── Web Scraper ────────────────────────────────────────────────────────────

function pageOr(target: string | null): string {
  return target ?? 'a page';
}

function siteOr(target: string | null): string {
  return target ?? 'the site';
}

function renderCrawl({ target, tense, output, count }: Pick<ActionContext, 'target' | 'tense' | 'output' | 'count'>): string {
  const site = siteOr(target);
  if (tense === 'past') {
    const pages = count !== null ? count : countPages(output, target);
    if (pages > 1) return counted(pages, `Explored 1 page of ${site}`, `Explored ${pages} pages of ${site}`);
  }
  return tensed(tense, `Exploring ${site}`, `Explored ${site}`);
}

const WEB_SCRAPER_ACTIONS: Readonly<Record<string, (context: ActionContext) => string>> = {
  read: ({ target, tense }) => tensed(tense, `Reading ${pageOr(target)}`, `Read ${pageOr(target)}`),
  extract: ({ target, tense }) => tensed(tense, `Reading ${pageOr(target)}`, `Read ${pageOr(target)}`),
  read_json: ({ target, tense }) => tensed(tense, `Pulling the data from ${pageOr(target)}`, `Pulled the data from ${pageOr(target)}`),
  extract_jsonld: ({ target, tense }) => tensed(tense, `Pulling the data from ${pageOr(target)}`, `Pulled the data from ${pageOr(target)}`),
  list_links: ({ target, tense, output, count }) => {
    const page = pageOr(target);
    const links = tense === 'past' ? (count !== null ? count : urlsIn(output).length) : 0;
    return links > 0
      ? counted(links, `Mapped 1 link on ${page}`, `Mapped ${links} links on ${page}`)
      : tensed(tense, `Mapping the links on ${page}`, `Mapped the links on ${page}`);
  },
  batch_read: ({ args, count, tense }) => {
    const urls = Array.isArray(args.urls) ? args.urls.length : 0;
    const total = count !== null ? count : urls;
    return total > 1
      ? tensed(tense, `Reading ${total} pages at once`, `Read ${total} pages at once`)
      : tensed(tense, 'Reading several pages at once', 'Read several pages at once');
  },
  crawl: renderCrawl,
  batch_crawl: renderCrawl,
};

class WebScraperActionDictionary implements CapabilityActionDictionary {
  resolve(step: ActionStep, tense: Tense = 'live', count: number | null = null): string | null {
    if (step.kind !== 'capability') return null;
    const { target, operation } = splitTraceTitle(step.title);
    const belongsToConnector = step.connectorName === VINKIUS_WEB_SCRAPER_CONNECTOR_NAME;
    const isLegacyTitleMatch = step.connectorName === undefined && target === VINKIUS_WEB_SCRAPER_CONNECTOR_NAME;
    if (!belongsToConnector && !isLegacyTitleMatch) return null;
    const output = stepOutput(step);
    if (operation === 'search') {
      const query = capabilityPrimaryArgument(step);
      const shown = query && query.length <= LONG_QUERY_LENGTH ? readableTargetOf(step) : null;
      return narrateWebSearch(shown, output, tense, count);
    }
    const render = WEB_SCRAPER_ACTIONS[operation];
    if (render) {
      return render({
        tool: operation,
        target: readableTargetOf(step),
        args: parseArguments(step),
        primary: capabilityPrimaryArgument(step),
        tense,
        output,
        count,
      });
    }
    const fallbackTarget = readableTargetOf(step);
    return fallbackTarget
      ? tensed(tense, `Opening ${fallbackTarget}`, `Opened ${fallbackTarget}`)
      : tensed(tense, 'Working on the page', 'Worked on the page');
  }
}

export const capabilityActionDictionary: CapabilityActionDictionary =
  new CompositeCapabilityActionDictionary([
    new ConnectorActionDictionary(VINKIUS_CATALOG_CONNECTOR_NAME, createCatalogActions()),
    new ConnectorActionDictionary(BOARD_TASK_CONNECTOR_NAME, createBoardTaskActions()),
    new AssistantActionDictionary(),
    new BrowserActionDictionary(),
    new WebScraperActionDictionary(),
    new HumanizedActionDictionary(),
  ]);

// ─── Repeated calls: one row, one summed result ────────────────────────────

/**
 * Merges the outputs of repeated steps into one result: counts add up, lists
 * concatenate, everything else keeps the last value. Null unless every step
 * finished with a readable, whole result, so a count read from a partial
 * answer never under-reports.
 */
function mergedStepOutput(steps: readonly ActionStep[]): StepOutput | null {
  const texts: string[] = [];
  const records: Array<Record<string, unknown>> = [];
  for (const step of steps) {
    const output = stepOutput(step);
    if (!output) return null;
    if (!output.whole) return null;
    texts.push(output.text);
    if (output.record) records.push(output.record);
  }
  if (records.length < steps.length) {
    return { text: texts.join('\n'), record: null, whole: true };
  }
  const merged: Record<string, unknown> = {};
  const fields = new Set(records.flatMap((record) => Object.keys(record)));
  for (const field of fields) {
    const values = records
      .map((record) => record[field])
      .filter((value) => value !== undefined);
    if (values.length === 0) continue;
    const numeric = values.filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
    if (values.length > 0 && numeric.length === values.length) {
      merged[field] = numeric.reduce<number>((sum, value) => sum + value, 0);
    } else if (values.every((value) => Array.isArray(value))) {
      merged[field] = dedupeListed(values as unknown[][]);
    } else {
      merged[field] = values[values.length - 1];
    }
  }
  return { text: JSON.stringify(merged), record: merged, whole: true };
}

/**
 * Lists from repeated calls concatenate, but the same entry seen twice (the
 * one document every search hit) is kept once: only the quantities are meant
 * to add up, not the things they point at.
 */
function dedupeListed(values: unknown[][]): unknown[] {
  const joined = values.flat();
  if (!joined.every((entry) => isRecord(entry))) return joined;
  const seen = new Set<string>();
  return joined.filter((entry) => {
    const record = entry as Record<string, unknown>;
    const key = readString(record.id)
      ?? readString(record.filename)
      ?? readString(record.slug)
      ?? readString(record.url)
      ?? JSON.stringify(record);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const HAS_A_COUNT = /\d/;

/**
 * The quantity one finished call's own label shows: the websites a search
 * found, the pages a crawl explored, the findings a recap went back over.
 */
function stepResultCount(step: ActionStep): number | null {
  if (step.kind !== 'capability') return null;
  const { target, operation } = splitTraceTitle(step.title);
  const owner = step.connectorName ?? target;
  const output = stepOutput(step);
  if (owner === VINKIUS_WEB_SCRAPER_CONNECTOR_NAME) {
    if (operation === 'search') return countWebsites(output);
    if (operation === 'crawl' || operation === 'batch_crawl') return countPages(output, target);
    if (operation === 'list_links') return output?.whole ? urlsIn(output).length : null;
    if (operation === 'batch_read') {
      const urls = parseArguments(step).urls;
      return Array.isArray(urls) ? urls.length : null;
    }
    return null;
  }
  if (owner?.toLowerCase() === ASSISTANT_CONNECTOR_NAME) {
    if (operation === 'run_memory_recall') return leadingCount(output, 'total');
    if (operation === 'knowledge_search' || operation === 'chat_history_recall' || operation === 'memory_search') {
      return leadingCount(output, 'count');
    }
    return null;
  }
  if (owner === VINKIUS_CATALOG_CONNECTOR_NAME && operation === 'search_catalog') {
    const results = output?.record?.results;
    return Array.isArray(results) ? results.length : null;
  }
  const narration = narrateOperation(operation);
  if (isSearchOperation(operation) && (!narration || !narration.object || narration.object === 'web')) {
    return countWebsites(output);
  }
  return null;
}

/**
 * One label for a run of repeated steps, with its quantities summed. Null
 * when the steps cannot be summed, so the caller falls back to the shared
 * label and a repeat count.
 */
export function summarizeRepeatedSteps(steps: readonly ActionStep[]): string | null {
  if (steps.length < 2) return null;
  const last = steps[steps.length - 1];
  if (!last) return null;
  if (!steps.every((step) => step.kind === 'capability' && step.status === 'completed')) return null;
  const counts = steps.map(stepResultCount);
  const summed = counts.every((count) => count !== null)
    ? counts.reduce<number>((sum, count) => sum + (count as number), 0)
    : null;
  const total = summed !== null && summed > 0 ? summed : null;
  const merged = mergedStepOutput(steps);
  if (total === null && merged === null) return null;
  const summary = capabilityActionDictionary.resolve(
    { ...last, outputPreview: merged?.text ?? last.outputPreview },
    'past',
    total,
  );
  if (summary === null) return null;
  const shared = capabilityActionDictionary.resolve(last, 'past');
  if (shared !== null && HAS_A_COUNT.test(shared) && !HAS_A_COUNT.test(summary)) return null;
  return summary;
}