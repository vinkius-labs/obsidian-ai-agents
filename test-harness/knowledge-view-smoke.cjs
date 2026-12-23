/* Behavioral smoke for the knowledge panel: the list, search, text preview,
 * retry and delete, the usage strip, the signed-out gate, and the Sync-now
 * button. Run:
 * node test-harness/build-bundles.cjs && node test-harness/knowledge-view-smoke.cjs */
const assert = require('node:assert');
const os = require('node:os');
const path = require('node:path');
const { install, findAll } = require('./dom-shim.cjs');
install(globalThis, []);

const { mountKnowledge } = require(path.join(os.tmpdir(), 'a2ui-check', 'knowledge-view-bundle.js'));

const drain = () => new Promise((resolve) => setTimeout(resolve, 10));
const count = (host, cls) => findAll(host, (node) => node.classList.contains(cls)).length;

function doc(overrides = {}) {
  return {
    id: 'doc-1',
    spaceId: null,
    space: null,
    filename: 'guide.md',
    contentType: 'text/markdown',
    sizeBytes: 2048,
    ingestedAt: '2026-12-23',
    status: 'ready',
    error: null,
    extractedAt: '2026-12-23',
    totalChunks: 10,
    embeddedChunks: 10,
    textReady: true,
    originalIsText: true,
    scope: 'space',
    chatId: null,
    preview: null,
    digestStatus: 'none',
    digestGeneratedAt: null,
    createdAt: '2026-12-23',
    updatedAt: '2026-12-23',
    ...overrides,
  };
}

function usage(overrides = {}) {
  return {
    bytes: 2048,
    documents: 1,
    byFamily: [],
    ready: 1,
    ingesting: 0,
    failed: 0,
    attention: 0,
    searchableChunks: 42,
    quotaBytes: 1024 * 1024 * 1024,
    organizationBytes: 2048,
    plan: 'Lite',
    planLabel: 'Lite',
    ...overrides,
  };
}

/** Finds the row action control whose aria-label begins with `prefix`. */
function action(host, prefix) {
  const icons = host.querySelectorAll('.clickable-icon');
  return icons.find((el) => (el.getAttribute('aria-label') ?? '').startsWith(prefix)) ?? null;
}

/** The panel's visible text: the dom-shim's textContent is per-node, so the
 *  assertion walks the subtree the way a reader would. */
function textOf(root) {
  if (root === null || root === undefined) return '';
  let out = typeof root.textContent === 'string' ? root.textContent : '';
  for (const child of root.children ?? []) out += ' ' + textOf(child);
  return out;
}

function baseClient(overrides = {}) {
  return {
    knowledgeUsage: async () => usage(overrides.usage ?? {}),
    knowledgeList: async () => ({ documents: overrides.docs ?? [doc()], total: (overrides.docs ?? [doc()]).length, page: 1, per: 50 }),
    knowledgeSearch: async () => {
      if (overrides.search !== undefined) return overrides.search;
      throw new Error('no search fixture');
    },
    knowledgeText: async () => overrides.text ?? 'body text',
    knowledgeRetry: async () => doc(),
    knowledgeDelete: async () => {},
  };
}

function baseSync(overrides = {}) {
  const calls = { run: 0 };
  return {
    calls,
    getStatus: () => ({ syncing: false, queued: 0, lastError: null, lastRunAt: null, ...overrides.status }),
    runNow: async () => {
      calls.run += 1;
      return { uploaded: [], updated: [], failed: [] };
    },
    getSettings: () => ({ enabled: true, mode: 'auto', folders: [], exclude: [], maxFileBytes: 10485760 }),
    dispose: () => {},
    setOnChange: () => {},
  };
}

async function open(view) {
  await view.onOpen();
  await drain();
  return view.contentEl;
}

async function main() {
  /* 1. Signed out: the callout, no panel body. */
  {
    const view = mountKnowledge(baseClient(), baseSync(), () => false);
    const host = await open(view);
    assert.strictEqual(count(host, 'callout-title-inner'), 1, 'signed out shows the sign-in callout');
    assert.strictEqual(count(host, 'vink-kb-list'), 0, 'signed out draws no list');
    await view.onClose();
  }

  /* 2. Loading: one spinner while reading, then the row lands. */
  {
    let resolveList;
    const list = new Promise((resolve) => { resolveList = resolve; });
    const client = Object.assign(baseClient(), {
      knowledgeList: () => list.then(() => ({ documents: [doc()], total: 1, page: 1, per: 50 })),
    });
    const view = mountKnowledge(client, baseSync(), () => true);
    void view.onOpen();
    await Promise.resolve();
    let host = view.contentEl;
    assert.strictEqual(count(host, 'vink-kb-spin'), 1, 'one spinner while reading the library');
    assert.strictEqual(count(host, 'vink-kb-row'), 0, 'no rows while reading');
    resolveList();
    await drain();
    host = view.contentEl;
    assert.strictEqual(count(host, 'vink-kb-row'), 1, 'the row lands once the list answers');
    assert.strictEqual(count(host, 'vink-kb-spin'), 0, 'the spinner leaves with the list');
    assert.strictEqual(count(host, 'vink-pill-ready'), 1, 'the ready pill');
    assert.ok(textOf(host).includes('ready'), 'the pill reads ready');
    await view.onClose();
  }

  /* 3. Failed document: the retry action fires. */
  {
    const retried = [];
    const client = Object.assign(
      baseClient({ docs: [doc({ id: 'bad', status: 'failed', textReady: false, error: 'boom' })] }),
      { knowledgeRetry: async (id) => { retried.push(id); return doc(); } },
    );
    const view = mountKnowledge(client, baseSync(), () => true);
    const host = await open(view);
    assert.strictEqual(count(host, 'vink-pill-failed'), 1, 'the failed pill');
    assert.strictEqual(count(host, 'vink-kb-error-text'), 1, 'the error text shows');
    const retry = action(host, 'Retry');
    assert.ok(retry !== null, 'a retry control exists on the failed row');
    retry.dispatch('click');
    await drain();
    assert.deepStrictEqual(retried, ['bad'], 'the retry ran');
    await view.onClose();
  }

  /* 4. Delete: the trash removes the document. */
  {
    const deleted = [];
    const client = Object.assign(
      baseClient({ docs: [doc({ id: 'gone', filename: 'gone.md' })] }),
      { knowledgeDelete: async (id) => { deleted.push(id); } },
    );
    const view = mountKnowledge(client, baseSync(), () => true);
    const host = await open(view);
    const trash = action(host, 'Remove');
    assert.ok(trash !== null, 'a remove control exists');
    trash.dispatch('click');
    await drain();
    assert.deepStrictEqual(deleted, ['gone'], 'the delete ran');
    await view.onClose();
  }

  /* 5. Search: results replace the list, ranked with a score. */
  {
    const hit = { document: doc({ id: 'hit', filename: 'contract.md', sizeBytes: 4096 }), score: 0.87, snippet: 'the contract says...' };
    const client = Object.assign(baseClient(), { knowledgeSearch: async () => [hit] });
    const view = mountKnowledge(client, baseSync(), () => true);
    const host = await open(view);
    const input = host.querySelector('input');
    input.value = 'contract';
    input.dispatch('keydown', { key: 'Enter' });
    await drain();
    assert.strictEqual(count(host, 'vink-kb-verdict'), 1, 'the search verdict shows');
    assert.strictEqual(count(host, 'vink-kb-row'), 1, 'the hit renders as a row');
    assert.ok(textOf(host).includes('87%'), 'the score reads as a percentage');
    /* Clearing the box drops back to the browse list: the search verdict
       leaves the pane. */
    input.value = '';
    input.dispatch('input');
    await drain();
    assert.strictEqual(count(host, 'vink-kb-verdict'), 0, 'clearing the search drops the verdict');
    await view.onClose();
  }

  /* 6. Search failure: the honest unavailable line. */
  {
    const client = Object.assign(baseClient(), { knowledgeSearch: async () => { throw new Error('embedder down'); } });
    const view = mountKnowledge(client, baseSync(), () => true);
    const host = await open(view);
    const input = host.querySelector('input');
    input.value = 'contract';
    input.dispatch('keydown', { key: 'Enter' });
    await drain();
    assert.ok(textOf(host).includes('Search is unavailable'), 'the search failure reads as unavailable');
    await view.onClose();
  }

  /* 7. Text preview: toggling a row opens and closes the detail. */
  {
    const client = baseClient({ text: 'the contract body' });
    const view = mountKnowledge(client, baseSync(), () => true);
    const host = await open(view);
    const preview = action(host, 'Preview');
    preview.dispatch('click');
    await drain();
    assert.strictEqual(count(host, 'vink-kb-detail'), 1, 'the detail pane opens');
    assert.ok(textOf(host).includes('the contract body'), 'the text lands inline');
    const close = action(host, 'Preview');
    close.dispatch('click');
    await drain();
    assert.strictEqual(count(host, 'vink-kb-detail'), 0, 'a second click closes the detail');
    await view.onClose();
  }

  /* 8. Partial state: embedded chunks lag the total. */
  {
    const client = baseClient({ docs: [doc({ embeddedChunks: 4, totalChunks: 10 })] });
    const view = mountKnowledge(client, baseSync(), () => true);
    const host = await open(view);
    assert.ok(textOf(host).includes('partial'), 'the partial pill reads partial');
    await view.onClose();
  }

  /* 9. Sync now: the button arms the engine. */
  {
    const sync = baseSync();
    const view = mountKnowledge(baseClient(), sync, () => true);
    const host = await open(view);
    const syncButton = host.querySelector('.vink-kb-sync');
    assert.ok(syncButton !== null, 'the sync button is present');
    syncButton.dispatch('click');
    await drain();
    assert.strictEqual(sync.calls.run, 1, 'sync now armed the engine');
    await view.onClose();
  }

  /* 10. Usage strip: quota line. */
  {
    const client = baseClient({ usage: { ready: 2, ingesting: 1, failed: 0, documents: 3, searchableChunks: 99, quotaBytes: 1024 * 1024 } });
    const view = mountKnowledge(client, baseSync(), () => true);
    const host = await open(view);
    assert.ok(textOf(host).includes('of'), 'the usage line carries the quota');
    assert.ok(textOf(host).includes('Lite'), 'the plan label shows');
    await view.onClose();
  }

  console.log('KNOWLEDGE VIEW SMOKE PASSED');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});