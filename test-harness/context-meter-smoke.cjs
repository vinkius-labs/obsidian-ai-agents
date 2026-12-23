/* The context card's behavioral smoke: the cloud's meter math (live frame,
 * measured prompt, cache averages, cost), the store's wiring onto it, and the
 * card's exact rows, order, visibility and placement. Run:
 * node test-harness/build-bundles.cjs && node test-harness/context-meter-smoke.cjs */
const assert = require('node:assert');
const { createRequire } = require('node:module');
const path = require('node:path');
require('./renderer-mirror.cjs');

const requireFromPlugin = createRequire(path.join(__dirname, '..', 'package.json'));
const tmp = process.env.TMPDIR ?? require('node:os').tmpdir();
const { contextMeterStatus, summarizeCacheHitRate } = requireFromPlugin(
  path.join(tmp, 'a2ui-check', 'context-meter-bundle.js'),
);
const { projectRunEvents } = requireFromPlugin(path.join(tmp, 'a2ui-check', 'projection-bundle.js'));

const PERCENT = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
const COST = new Intl.NumberFormat(undefined, {
  style: 'currency',
  currency: 'USD',
  minimumFractionDigits: 2,
  maximumFractionDigits: 6,
});

const composition = (values) => ({
  systemPromptChars: values.system,
  metaContextChars: values.meta,
  connectionsChars: values.connections,
  systemToolsChars: values.systemTools,
  messagesChars: values.messages,
});

function assistant(context) {
  return {
    id: `m-${Math.random()}`,
    chatId: 'chat',
    role: 'assistant',
    content: '',
    attachments: [],
    isInternal: false,
    createdAt: '',
    sortOrder: 0,
    ...(context === undefined ? {} : { generation: { context } }),
  };
}

function user() {
  return {
    id: `u-${Math.random()}`,
    chatId: 'chat',
    role: 'user',
    content: 'hi',
    attachments: [],
    isInternal: false,
    createdAt: '',
    sortOrder: 0,
  };
}

const DESCRIPTOR = { contextWindowTokens: 8000, inputCostPerMillion: 3 };

function inputs(overrides = {}) {
  return {
    hasModel: true,
    descriptor: DESCRIPTOR,
    isResponding: false,
    live: null,
    messages: [],
    ...overrides,
  };
}

/* 1. The meter math, straight against the cloud's context-meter.ts. */
{
  // No model: no reading at all (the dashed placeholder ring, no card).
  const noModel = contextMeterStatus(inputs({ hasModel: false }));
  assert.strictEqual(noModel.status, 'no-model');
  assert.strictEqual(noModel.reading, null);

  // A chosen model, no messages yet: the idle reading fills the ring's window.
  const idle = contextMeterStatus(inputs());
  assert.strictEqual(idle.status, 'idle');
  assert.strictEqual(idle.reading.usedTokens, 0);
  assert.strictEqual(idle.reading.maxTokens, 8000);
  assert.strictEqual(idle.reading.costUsd, 0);
  assert.strictEqual(idle.reading.sessionCacheHitRate, null);
  assert.deepStrictEqual(idle.reading.composition, composition({
    system: 0, meta: 0, connections: 0, systemTools: 0, messages: 0,
  }));

  // A model with no window and no message to measure: no reading.
  const noWindow = contextMeterStatus(inputs({
    descriptor: { contextWindowTokens: null, inputCostPerMillion: 3 },
  }));
  assert.strictEqual(noWindow.status, 'idle');
  assert.strictEqual(noWindow.reading, null);

  // The measured prompt: tokens, window, composition, latest cache and cost.
  const measured = contextMeterStatus(inputs({
    messages: [
      user(),
      assistant({
        actualInputTokens: 1000,
        cacheReadTokens: 400,
        contextWindowTokens: 8000,
        promptComposition: composition({ system: 100, meta: 50, connections: 100, systemTools: 50, messages: 700 }),
      }),
    ],
  }));
  assert.strictEqual(measured.status, 'measured');
  assert.strictEqual(measured.reading.usedTokens, 1000);
  assert.strictEqual(measured.reading.maxTokens, 8000);
  assert.strictEqual(measured.reading.latestCacheHitRate, 0.4);
  assert.strictEqual(measured.reading.sessionCacheHitRate, 0.4);
  assert.strictEqual(measured.reading.sessionCacheSampledRequests, 1);
  assert.strictEqual(measured.reading.costUsd, 0.003);
  assert.deepStrictEqual(measured.reading.composition, composition({
    system: 100, meta: 50, connections: 100, systemTools: 50, messages: 700,
  }));

  // The latest measured prompt wins; the session average sums every sample.
  const averaged = contextMeterStatus(inputs({
    messages: [
      assistant({ actualInputTokens: 1000, cacheReadTokens: 400 }),
      assistant({ actualInputTokens: 2000, cacheReadTokens: 1000 }),
    ],
  }));
  assert.strictEqual(averaged.reading.usedTokens, 2000);
  assert.strictEqual(averaged.reading.latestCacheHitRate, 0.5);
  assert.strictEqual(averaged.reading.sessionCacheSampledRequests, 2);
  assert.ok(Math.abs(averaged.reading.sessionCacheHitRate - 1400 / 3000) < 1e-9);

  // A sample without a cache count is skipped, exactly as the cloud skips it.
  const skipped = contextMeterStatus(inputs({
    messages: [
      assistant({ actualInputTokens: 1000 }),
      assistant({ actualInputTokens: 2000, cacheReadTokens: 1000 }),
    ],
  }));
  assert.strictEqual(skipped.reading.sessionCacheSampledRequests, 1);
  assert.strictEqual(skipped.reading.sessionCacheHitRate, 0.5);

  // The live frame wins while responding, composition included, and joins the
  // session average with the measured samples.
  const live = contextMeterStatus(inputs({
    isResponding: true,
    live: {
      inputTokens: 3000,
      cacheReadTokens: 1500,
      composition: composition({ system: 10, meta: 10, connections: 10, systemTools: 10, messages: 60 }),
    },
    messages: [assistant({ actualInputTokens: 2000, cacheReadTokens: 1000 })],
  }));
  assert.strictEqual(live.status, 'live');
  assert.strictEqual(live.reading.usedTokens, 3000);
  assert.strictEqual(live.reading.latestCacheHitRate, 0.5);
  assert.strictEqual(live.reading.sessionCacheSampledRequests, 2);
  assert.ok(Math.abs(live.reading.sessionCacheHitRate - 2500 / 5000) < 1e-9);
  assert.deepStrictEqual(live.reading.composition, composition({
    system: 10, meta: 10, connections: 10, systemTools: 10, messages: 60,
  }));

  // A zero live count falls back to the measured reading (cloud behaviour).
  const zeroLive = contextMeterStatus(inputs({
    isResponding: true,
    live: { inputTokens: 0, cacheReadTokens: 0 },
    messages: [assistant({ actualInputTokens: 2000, cacheReadTokens: 1000 })],
  }));
  assert.strictEqual(zeroLive.status, 'measured');
  assert.strictEqual(zeroLive.reading.usedTokens, 2000);

  // The message's own window answers when the descriptor carries none.
  const messageWindow = contextMeterStatus(inputs({
    descriptor: { contextWindowTokens: null, inputCostPerMillion: null },
    messages: [assistant({ actualInputTokens: 1000, contextWindowTokens: 4000 })],
  }));
  assert.strictEqual(messageWindow.reading.maxTokens, 4000);
  assert.strictEqual(messageWindow.reading.costUsd, null);

  // The summary itself: zero and negative inputs never sample.
  assert.strictEqual(summarizeCacheHitRate([]), null);
  assert.strictEqual(summarizeCacheHitRate([{ inputTokens: 0, cacheReadTokens: 1 }]), null);
  assert.strictEqual(summarizeCacheHitRate([{ inputTokens: 10, cacheReadTokens: -1 }]), null);
  assert.deepStrictEqual(
    summarizeCacheHitRate([{ inputTokens: 10, cacheReadTokens: 2 }, { inputTokens: 10 }]),
    { hitRate: 0.2, sampledRequests: 1 },
  );
}

/* 2. The live frame: the projection carries the provider's context-usage
 *  values the card reads while a run responds. */
{
  const projection = projectRunEvents([
    {
      sequence: 1,
      type: 'context-usage',
      payload: {
        inputTokens: 1500,
        cacheReadTokens: 300,
        composition: composition({ system: 10, meta: 10, connections: 10, systemTools: 10, messages: 60 }),
      },
    },
  ]);
  assert.strictEqual(projection.contextInputTokens, 1500);
  assert.strictEqual(projection.contextCacheReadTokens, 300);
  assert.deepStrictEqual(projection.promptComposition, composition({
    system: 10, meta: 10, connections: 10, systemTools: 10, messages: 60,
  }));

  // A frame without a cache count keeps the last one, as the cloud does.
  const kept = projectRunEvents([
    { sequence: 1, type: 'context-usage', payload: { inputTokens: 1500, cacheReadTokens: 300 } },
    { sequence: 2, type: 'context-usage', payload: { inputTokens: 2000 } },
  ]);
  assert.strictEqual(kept.contextInputTokens, 2000);
  assert.strictEqual(kept.contextCacheReadTokens, 300);
  assert.strictEqual(kept.promptComposition, undefined);
}

/* 3. The store wires the same reading from its own models and messages. */
async function storeSuite() {
  const { VinkiusStore } = requireFromPlugin(path.join(tmp, 'a2ui-check', 'state-bundle.js'));

  const page = (data) => ({ data, meta: { current_page: 1, last_page: 1, per_page: 15, total: data.length } });
  const chat = { id: 'chat', projectId: 'p', title: 'Chat', pinned: false, sortOrder: 0, createdAt: '', updatedAt: '' };

  function client({ models, messages = [], prefs = null }) {
    return {
      snapshot: async () => ({
        projects: [{ id: 'p', name: 'P', isDefault: true, sortOrder: 0, createdAt: '', updatedAt: '', chats: [chat] }],
        activeProjectId: 'p',
        activeChatId: 'chat',
        activeMessagesTotal: messages.length,
        activeMessages: [],
      }),
      messagesWindow: async () => ({ messages }),
      modelsSnapshot: async () => models,
      usagePlan: async () => 'paid',
      modelPrefs: async () => prefs,
      agentsList: async () => [],
      instructionsList: async () => [],
      listSpaces: async () => page([]),
      listPinnedSessions: async () => page([]),
    };
  }

  const configured = {
    providers: [],
    configuredModels: [{
      providerId: 'p',
      id: 'm',
      name: 'Model',
      enabled: true,
      contextWindowTokens: 8000,
      inputCostPerMillion: 3,
    }],
    activeModel: { providerId: 'p', modelId: 'm' },
    vinkiusModel: null,
  };

  // Idle: the pinned model's window and price, no tokens spent yet.
  {
    const store = new VinkiusStore(client({ models: configured, prefs: { providerId: 'p', modelId: 'm' } }));
    await store.refresh();
    const meter = store.getContextMeter();
    assert.strictEqual(meter.status, 'idle');
    assert.strictEqual(meter.reading.maxTokens, 8000);
    assert.strictEqual(meter.reading.costUsd, 0);
  }

  // Measured: the message metadata the plugin persists feeds the card.
  {
    const store = new VinkiusStore(client({
      models: configured,
      prefs: { providerId: 'p', modelId: 'm' },
      messages: [assistant({
        actualInputTokens: 1000,
        cacheReadTokens: 400,
        contextWindowTokens: 8000,
        promptComposition: composition({ system: 100, meta: 50, connections: 100, systemTools: 50, messages: 700 }),
      })],
    }));
    await store.refresh();
    const meter = store.getContextMeter();
    assert.strictEqual(meter.status, 'measured');
    assert.strictEqual(meter.reading.usedTokens, 1000);
    assert.strictEqual(meter.reading.latestCacheHitRate, 0.4);
    assert.strictEqual(meter.reading.sessionCacheSampledRequests, 1);
  }

  // The Vinkius default model keeps its own window fallback (no price).
  {
    const store = new VinkiusStore(client({
      models: {
        providers: [],
        configuredModels: [],
        activeModel: null,
        vinkiusModel: {
          providerId: 'vinkius',
          modelId: 'default',
          name: 'Vinkius',
          available: true,
          contextWindowTokens: 128000,
        },
      },
    }));
    await store.refresh();
    const meter = store.getContextMeter();
    assert.strictEqual(meter.status, 'idle');
    assert.strictEqual(meter.reading.maxTokens, 128000);
    assert.strictEqual(meter.reading.costUsd, null);
  }

  // No model: the placeholder ring, no reading, no card.
  {
    const store = new VinkiusStore(client({
      models: { providers: [], configuredModels: [], activeModel: null, vinkiusModel: null },
    }));
    await store.refresh();
    assert.strictEqual(store.getContextMeter().status, 'no-model');
    assert.strictEqual(store.getContextMeter().reading, null);
  }
}

/* 4. The card: rows, order, visibility and placement, against a minimal DOM. */
async function cardSuite() {
  const { Element, install } = require('./dom-shim.cjs');

  // The shim's class list knows add/toggle; the card also removes a class.
  Object.getPrototypeOf(new Element('div').classList).remove = function remove(name) {
    this.set.delete(name);
  };
  Element.prototype.append = function append(...nodes) {
    for (const node of nodes) this.appendChild(node);
  };
  Element.prototype.contains = function contains(node) {
    if (node === this) return true;
    return this.children.some((child) => child.contains(node));
  };
  Element.prototype.removeAttribute = function removeAttribute(name) {
    delete this.attributes[name];
  };
  Element.prototype.removeEventListener = function removeEventListener(type, fn) {
    const list = this.listeners.get(type) ?? [];
    this.listeners.set(type, list.filter((candidate) => candidate !== fn));
  };
  Element.prototype.getBoundingClientRect = function getBoundingClientRect() {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  };
  Object.defineProperty(Element.prototype, 'firstElementChild', {
    configurable: true,
    get() {
      return this.children[0] ?? null;
    },
  });

  const { document } = install(globalThis, []);
  const documentListeners = new Map();
  document.addEventListener = (type, fn) => {
    documentListeners.set(type, [...(documentListeners.get(type) ?? []), fn]);
  };
  document.removeEventListener = (type, fn) => {
    documentListeners.set(type, (documentListeners.get(type) ?? []).filter((candidate) => candidate !== fn));
  };
  document.dispatch = (type, event) => {
    for (const fn of documentListeners.get(type) ?? []) fn(event);
  };
  document.body = new Element('body');
  /* The renderer IS the global (Electron): the card reads the viewport size and
   * the timer surface off window, so the mirror carries them. */
  globalThis.window = globalThis;
  globalThis.innerWidth = 1200;
  globalThis.innerHeight = 800;

  const { ContextMeterCard } = requireFromPlugin(path.join(tmp, 'a2ui-check', 'context-card-bundle.js'));

  const anchor = new Element('button');
  anchor.getBoundingClientRect = () => ({ left: 472, top: 400, right: 500, bottom: 428, width: 28, height: 28 });
  const card = new ContextMeterCard(anchor, document.body);
  card.el.getBoundingClientRect = () => ({ left: 0, top: 0, right: 288, bottom: 220, width: 288, height: 220 });

  const measured = contextMeterStatus(inputs({
    messages: [assistant({
      actualInputTokens: 1000,
      cacheReadTokens: 400,
      contextWindowTokens: 8000,
      promptComposition: composition({ system: 100, meta: 50, connections: 100, systemTools: 50, messages: 700 }),
    })],
  }));
  card.update(measured);
  assert.strictEqual(card.el.getAttribute('aria-hidden'), 'true', 'closed until hovered');

  anchor.dispatch('pointerenter');
  assert.strictEqual(card.el.getAttribute('aria-hidden'), 'false');
  assert.ok(card.el.classList.contains('is-open'));
  assert.strictEqual(anchor.getAttribute('aria-describedby'), card.el.id);

  const [head, progress, ...rows] = card.el.children;
  assert.strictEqual(head.children[0].textContent, 'Context');
  assert.strictEqual(head.children[1].textContent, PERCENT.format(0.125));
  assert.strictEqual(progress.children[0].style.width, '12.5%');
  assert.strictEqual(rows.length, 8, 'five composition rows, cache, session and cost');
  assert.deepStrictEqual(
    rows.map((row) => row.children[0].textContent),
    ['Messages', 'AI Connections', 'System tools', 'System prompt', 'Meta context', 'Cache hit rate', 'Session average (1 requests)', 'Cost'],
  );
  assert.deepStrictEqual(
    rows.slice(0, 5).map((row) => row.children[1].textContent),
    [0.7, 0.1, 0.05, 0.1, 0.05].map((value) => PERCENT.format(value)),
  );
  assert.strictEqual(rows[5].children[1].textContent, PERCENT.format(0.4));
  assert.strictEqual(rows[6].children[1].textContent, PERCENT.format(0.4));
  assert.strictEqual(rows[7].children[1].textContent, COST.format(0.003));
  assert.strictEqual(rows[6].hidden, false);
  assert.strictEqual(rows[7].hidden, false);
  assert.strictEqual(card.el.style.left, '212px', 'right-aligned to the ring');
  assert.strictEqual(card.el.style.top, '176px', 'above the ring');

  // Escape closes; a fresh hover reopens.
  document.dispatch('keydown', { key: 'Escape' });
  assert.strictEqual(card.el.getAttribute('aria-hidden'), 'true');
  anchor.dispatch('pointerenter');
  assert.strictEqual(card.el.getAttribute('aria-hidden'), 'false');

  // Leaving closes after the grace period that bridges the gap.
  anchor.dispatch('pointerleave');
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.strictEqual(card.el.getAttribute('aria-hidden'), 'true');

  // The cloud keeps the session row once a prompt is measured, even when no
  // sample carried a cache count; the price row drops out without a price.
  const bare = contextMeterStatus(inputs({
    descriptor: { contextWindowTokens: 8000, inputCostPerMillion: null },
    messages: [assistant({ actualInputTokens: 1000 })],
  }));
  card.update(bare);
  anchor.dispatch('pointerenter');
  assert.strictEqual(card.el.getAttribute('aria-hidden'), 'false');
  const bareRows = card.el.children.slice(2);
  assert.strictEqual(bareRows[6].hidden, false, 'the cloud keeps the session row');
  assert.strictEqual(bareRows[6].children[0].textContent, 'Session average (0 requests)');
  assert.strictEqual(bareRows[7].hidden, true, 'no price to show');

  // Idle has no session average to average yet, and a priced model shows $0.00.
  card.update(contextMeterStatus(inputs()));
  const idleRows = card.el.children.slice(2);
  assert.strictEqual(idleRows[6].hidden, true, 'idle has no session row');
  assert.strictEqual(idleRows[7].hidden, false, 'idle shows the zero cost');
  assert.strictEqual(idleRows[7].children[1].textContent, COST.format(0));

  // No reading: the card hides and stays out of the way.
  card.update(contextMeterStatus(inputs({ hasModel: false })));
  assert.strictEqual(card.el.getAttribute('aria-hidden'), 'true');

  card.destroy();
  assert.strictEqual(card.el.parentElement, null, 'destroy detaches the card');
}

(async () => {
  await storeSuite();
  await cardSuite();
  console.log('CONTEXT METER CHECK: math, store wiring, card rows and placement passed');
})().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
